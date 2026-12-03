/**
 * contracts/generate.ts
 *
 * Builds contracts from the operations of a dereferenced OpenAPI document.
 * Pure: no file writing, no network, no CLI wiring. Every contract is checked
 * against the shared contract schema before it is returned.
 */

import { resolve } from 'node:path';
import type { OpenAPI } from 'openapi-types';
import type { GenerateConfig } from '../config/schema.js';
import { ContractSchema, type Contract } from '../contract/schema.js';
import { expandContract } from '../contract/expand.js';
import type { ResolvedContract } from './types.js';

export interface GenerateResult {
  contracts: ResolvedContract[];
  untested: { operation: string; reason: string }[];
}

/** Raised for configuration problems and for `onMissing: error`; lists every problem. */
export class GenerateError extends Error {
  constructor(readonly problems: string[]) {
    super(
      problems.length === 1
        ? (problems[0] as string)
        : `Contract generation failed with ${problems.length} problems:\n- ${problems.join('\n- ')}`
    );
    this.name = 'GenerateError';
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const METHOD_ORDER: Method[] = ['GET', 'POST', 'PUT', 'DELETE'];
const WRITE_METHODS = new Set<Method>(['POST', 'PUT', 'DELETE']);
const BODY_METHODS = new Set<Method>(['POST', 'PUT']);

type Json = Record<string, unknown>;

export function buildContractsFromSpec(
  spec: OpenAPI.Document,
  specPath: string,
  options: GenerateConfig,
  safety: { allowWriteMethods: boolean }
): GenerateResult {
  const writes = options.methods.filter((method) => WRITE_METHODS.has(method));
  if (writes.length > 0 && !safety.allowWriteMethods)
    throw new GenerateError([
      `generate.methods includes ${writes.join(', ')}, which requires safety.allowWriteMethods: true`,
    ]);

  const absoluteSpec = resolve(specPath);
  const include = options.include.map(globToRegExp);
  const exclude = options.exclude.map(globToRegExp);
  const contracts: ResolvedContract[] = [];
  const untested: GenerateResult['untested'] = [];
  const errors: string[] = [];

  const paths = (spec.paths ?? {}) as Record<string, Json | undefined>;
  for (const path of Object.keys(paths).sort()) {
    if (!include.some((re) => re.test(path)) || exclude.some((re) => re.test(path))) continue;
    const item = paths[path];
    if (!item) continue;
    for (const method of METHOD_ORDER) {
      if (!options.methods.includes(method)) continue;
      const operation = item[method.toLowerCase()] as Json | undefined;
      if (!operation) continue;

      const operationId =
        typeof operation['operationId'] === 'string' ? operation['operationId'] : '';
      const label = operationId || `${method} ${path}`;
      const problems: string[] = [];
      const built = buildOperation({
        path,
        method,
        operation,
        label,
        options,
        problems,
        specPath: absoluteSpec,
      });

      if (problems.length > 0) {
        if (options.onMissing === 'error') errors.push(...problems.map((p) => `${label}: ${p}`));
        else untested.push({ operation: label, reason: problems.join('; ') });
        continue;
      }
      if (built) {
        try {
          contracts.push(...toResolved(built, label, absoluteSpec));
        } catch (error) {
          errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  if (errors.length > 0) throw new GenerateError(errors);
  return { contracts, untested };
}

// ---------------------------------------------------------------------------
// One operation
// ---------------------------------------------------------------------------

interface OperationInput {
  path: string;
  method: Method;
  operation: Json;
  label: string;
  options: GenerateConfig;
  problems: string[];
  specPath: string;
}

function buildOperation(input: OperationInput): Json | undefined {
  const { path, method, operation, options, problems } = input;
  const fixtures: Record<string, { soql: string; field: string }> = {};

  const useFixture = (name: string, reason: string): boolean => {
    const fixture = options.fixtureDefaults[name];
    if (!fixture) {
      problems.push(`${reason} has no generate.fixtureDefaults.${name}`);
      return false;
    }
    fixtures[name] = { soql: fixture.soql, field: fixture.field };
    return true;
  };

  for (const match of path.matchAll(/\{([^{}]+)\}/g))
    useFixture(match[1] as string, `path parameter "${match[1]}"`);

  const raw: Json = {
    spec: input.specPath,
    endpoint: path,
    method,
  };
  const status = lowestSuccessStatus(operation['responses']);
  if (status !== undefined) raw['expectedStatus'] = status;

  let cases: { name: string; body: Json }[] | undefined;
  if (BODY_METHODS.has(method) && options.bodyFrom !== 'none') {
    const media = jsonMedia(operation['requestBody']);
    const bodies =
      options.bodyFrom === 'example'
        ? exampleBodies(media, problems)
        : schemaBody(media, problems, options);
    if (bodies) {
      const bound = bodies.map((entry) => ({
        name: entry.name,
        body: applyBindings(entry.body, options.bodyBindings, useFixture) as Json,
      }));
      if (bound.length === 1 && bound[0] && bound[0].name === '') raw['body'] = bound[0].body;
      else cases = bound;
    }
  }

  if (problems.length > 0) return undefined;
  raw['fixtures'] = fixtures;
  if (cases) raw['cases'] = cases;
  return raw;
}

function toResolved(raw: Json, label: string, specPath: string): ResolvedContract[] {
  const parsed: Contract = ContractSchema.parse(raw);
  const expanded = expandContract(parsed);
  const hasCases = (parsed.cases?.length ?? 0) > 0;
  return expanded.map((entry) => {
    const id = hasCases ? `generated:${label} > ${entry.name}` : `generated:${label}`;
    return {
      id,
      ...(hasCases ? { caseName: entry.name } : {}),
      origin: { kind: 'generate' as const, detail: label },
      contract: entry.contract,
      specPath,
      tags: ['generated', ...entry.tags],
      ...(entry.skipped !== undefined ? { skipped: entry.skipped } : {}),
      warnings: [],
    };
  });
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function lowestSuccessStatus(responses: unknown): number | undefined {
  if (!isObject(responses)) return undefined;
  const codes = Object.keys(responses)
    .filter((key) => /^2\d\d$/.test(key))
    .map(Number)
    .sort((a, b) => a - b);
  return codes[0];
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

function jsonMedia(requestBody: unknown): Json | undefined {
  if (!isObject(requestBody)) return undefined;
  const content = requestBody['content'];
  if (!isObject(content)) return undefined;
  const media = content['application/json'] ?? Object.values(content)[0];
  return isObject(media) ? media : undefined;
}

/** Unnamed body (`name: ''`) for a single example, one named entry per `examples` key. */
function exampleBodies(
  media: Json | undefined,
  problems: string[]
): { name: string; body: Json }[] | undefined {
  if (!media) {
    problems.push('no JSON request body in the spec (bodyFrom: example)');
    return undefined;
  }
  const examples = media['examples'];
  if (isObject(examples) && Object.keys(examples).length > 0) {
    const named: { name: string; body: Json }[] = [];
    for (const [name, entry] of Object.entries(examples)) {
      const value = isObject(entry) ? entry['value'] : undefined;
      if (isObject(value)) named.push({ name, body: structuredClone(value) });
      else problems.push(`request body example "${name}" is not a JSON object`);
    }
    return named.length > 0 ? named : undefined;
  }
  const schema = media['schema'];
  const single = isObject(media['example'])
    ? media['example']
    : isObject(schema) && isObject(schema['example'])
      ? schema['example']
      : undefined;
  if (!single) {
    problems.push('no request body example in the spec (bodyFrom: example)');
    return undefined;
  }
  return [{ name: '', body: structuredClone(single) }];
}

function schemaBody(
  media: Json | undefined,
  problems: string[],
  options: GenerateConfig
): { name: string; body: Json }[] | undefined {
  const schema = media?.['schema'];
  if (!isObject(schema)) {
    problems.push('no request body schema in the spec (bodyFrom: schema)');
    return undefined;
  }
  void options;
  const body = buildFromSchema(schema, '', problems);
  return isObject(body) ? [{ name: '', body }] : undefined;
}

function mergedSchema(schema: Json): Json {
  const all = schema['allOf'];
  if (!Array.isArray(all)) return schema;
  const properties: Json = isObject(schema['properties']) ? { ...schema['properties'] } : {};
  const required = new Set<string>(
    Array.isArray(schema['required']) ? (schema['required'] as string[]) : []
  );
  for (const part of all) {
    if (!isObject(part)) continue;
    const merged = mergedSchema(part);
    Object.assign(properties, isObject(merged['properties']) ? merged['properties'] : {});
    for (const name of Array.isArray(merged['required']) ? (merged['required'] as string[]) : [])
      required.add(name);
  }
  return { ...schema, type: schema['type'] ?? 'object', properties, required: [...required] };
}

/** Builds a minimal value: required properties only, from example, default, enum[0], then type. */
function buildFromSchema(rawSchema: Json, where: string, problems: string[]): unknown {
  const schema = mergedSchema(rawSchema);
  if (schema['example'] !== undefined && where !== '') return structuredClone(schema['example']);
  if (schema['default'] !== undefined) return structuredClone(schema['default']);
  const choices = schema['enum'];
  if (Array.isArray(choices) && choices.length > 0) return structuredClone(choices[0]);

  const type = schema['type'] ?? (isObject(schema['properties']) ? 'object' : undefined);
  switch (type) {
    case 'object': {
      const properties = isObject(schema['properties']) ? schema['properties'] : {};
      const required = Array.isArray(schema['required']) ? (schema['required'] as string[]) : [];
      const out: Json = {};
      for (const name of required) {
        const property = properties[name];
        const here = where ? `${where}.${name}` : name;
        if (!isObject(property)) {
          problems.push(`required property "${here}" has no schema to build a value from`);
          continue;
        }
        const value = buildFromSchema(property, here, problems);
        if (value !== undefined) out[name] = value;
      }
      return out;
    }
    case 'array':
      return [];
    case 'string':
      return stringDefault(schema['format']);
    case 'integer':
      return typeof schema['minimum'] === 'number' ? Math.ceil(schema['minimum']) : 0;
    case 'number':
      return typeof schema['minimum'] === 'number' ? schema['minimum'] : 0;
    case 'boolean':
      return false;
    default:
      problems.push(
        `required property "${where || '(body)'}" has no example, default, enum or type`
      );
      return undefined;
  }
}

function stringDefault(format: unknown): string {
  switch (format) {
    case 'email':
      return 'user@example.com';
    case 'date-time':
      return '2025-01-01T00:00:00Z';
    case 'date':
      return '2025-01-01';
    case 'uuid':
      return '00000000-0000-4000-8000-000000000000';
    case 'uri':
    case 'url':
      return 'https://example.com';
    default:
      return 'string';
  }
}

/** Replaces values of properties named in `bindings` with `{fixture}` placeholders. */
function applyBindings(
  value: unknown,
  bindings: Record<string, string>,
  useFixture: (name: string, reason: string) => boolean
): unknown {
  if (Array.isArray(value)) return value.map((item) => applyBindings(item, bindings, useFixture));
  if (!isObject(value)) return value;
  const out: Json = {};
  for (const [key, child] of Object.entries(value)) {
    const fixture = Object.hasOwn(bindings, key) ? bindings[key] : undefined;
    if (fixture !== undefined) {
      useFixture(fixture, `bodyBindings.${key}`);
      out[key] = `{${fixture}}`;
    } else out[key] = applyBindings(child, bindings, useFixture);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `**` matches anything, `*` anything except `/`, `?` one character except `/`. */
function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] as string;
    if (char === '*') {
      if (glob[index + 1] === '*') {
        source += '.*';
        index += 1;
        if (glob[index + 1] === '/') index += 1;
      } else source += '[^/]*';
    } else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}
