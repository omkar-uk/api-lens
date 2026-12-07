/**
 * validator/schema.ts
 *
 * Two responsibilities:
 * 1. Pre-check: confirm the endpoint path and HTTP method exist in the OpenAPI spec.
 * 2. Response validation: validate the HTTP response body against the OpenAPI schema
 *    for the returned HTTP status code.
 *
 * Design note (OpenAPI 3.0 vs JSON Schema):
 *   OpenAPI 3.0 is based on a draft of JSON Schema but differs in a few ways:
 *   - Uses `nullable: true` instead of `type: ["string", "null"]`
 *   - Does not support `$schema`
 *   AJV is configured with `strict: false` to tolerate these differences,
 *   and we map `nullable: true` → `type: [..., "null"]` before validation.
 */

import { createRequire } from 'module';
import type { OpenAPI, OpenAPIV3 } from 'openapi-types';
import type { ValidationError } from '../report/index.js';
import { describeActualValue } from '../report/describe.js';
import type { ErrorObject } from 'ajv';

// AJV is a CommonJS package; use createRequire for compatibility with ESM + nodenext.
// The CJS module exports { default: AjvClass, Ajv: AjvClass, ... }
const _require = createRequire(import.meta.url);
const AjvModule = _require('ajv') as {
  default: new (opts: Record<string, unknown>) => AjvInstance;
};
const addFormatsModule = _require('ajv-formats') as { default: (ajv: AjvInstance) => void };

interface AjvInstance {
  compile(schema: Record<string, unknown>): ValidateFunction;
  removeSchema(schema: Record<string, unknown>): unknown;
}

interface ValidateFunction {
  (data: unknown): boolean;
  errors: ErrorObject[] | null | undefined;
}

// ---------------------------------------------------------------------------
// AJV setup
// ---------------------------------------------------------------------------

const ajv: AjvInstance = new AjvModule.default({
  strict: false, // OpenAPI 3.0 keywords (nullable, etc.) would otherwise cause errors
  allErrors: true, // Collect all errors, not just the first
  // Ajv otherwise console.warn()s about unknown formats while the TUI owns the
  // screen, which shifts the live region and leaves duplicate frames behind.
  logger: false,
});
addFormatsModule.default(ajv);

// ---------------------------------------------------------------------------
// Pre-check
// ---------------------------------------------------------------------------

/**
 * Confirm the path and HTTP method are documented in the OpenAPI spec.
 *
 * @param spec  Fully-dereferenced OpenAPI document.
 * @param endpoint  Path from the contract (may include {pathVar} placeholders).
 * @param method    HTTP method (case-insensitive).
 */
export function validateRoute(
  spec: OpenAPI.Document,
  endpoint: string,
  method: string
): { ok: boolean; message: string } {
  const paths = spec.paths;

  if (!paths || typeof paths !== 'object' || !(endpoint in paths)) {
    return {
      ok: false,
      message: `Route not documented: "${endpoint}" not found in the OpenAPI specification.`,
    };
  }

  const pathItem = (paths as Record<string, Record<string, unknown>>)[endpoint];
  const lowerMethod = method.toLowerCase();

  if (!pathItem || !pathItem[lowerMethod]) {
    return {
      ok: false,
      message: `Method "${method}" not documented for route "${endpoint}".`,
    };
  }

  return { ok: true, message: 'Route pre-check passed.' };
}

// ---------------------------------------------------------------------------
// Response validation
// ---------------------------------------------------------------------------

export type ResponseValidationResult =
  { valid: true } | { valid: false; contractFailure: boolean; errors: ValidationError[] };

/**
 * Validate an HTTP response body against the OpenAPI schema for the
 * returned status code.
 *
 * @param spec        Fully-dereferenced OpenAPI document.
 * @param endpoint    Endpoint path as written in the spec (with {vars}).
 * @param method      HTTP method used.
 * @param statusCode  The actual HTTP status code returned.
 * @param body        The raw response body text.
 * @returns           Validation result.
 */
export function validateResponse(
  spec: OpenAPI.Document,
  endpoint: string,
  method: string,
  statusCode: number,
  body: string,
  allowExtraFields = false
): ResponseValidationResult {
  // Locate the operation in the spec
  const paths = spec.paths as Record<string, Record<string, unknown>> | undefined;
  const pathItem = paths?.[endpoint];

  if (!pathItem) {
    return {
      valid: false,
      contractFailure: false,
      errors: [
        {
          field: 'endpoint',
          category: 'schema',
          message: `Path "${endpoint}" not found in spec during response validation.`,
        },
      ],
    };
  }

  const operation = pathItem[method.toLowerCase()] as OpenAPIV3.OperationObject | undefined;
  if (!operation) {
    return {
      valid: false,
      contractFailure: false,
      errors: [
        {
          field: 'method',
          category: 'schema',
          message: `Method "${method}" not found in spec for path "${endpoint}".`,
        },
      ],
    };
  }

  // Find the response entry for the actual status code.
  // OpenAPI allows both numeric and string keys ("200" vs 200).
  const responses = operation.responses as Record<string, OpenAPIV3.ResponseObject> | undefined;

  if (!responses) {
    // No responses defined in spec — treat any response as valid
    return { valid: true };
  }

  const statusKey = String(statusCode);
  const responseSpec = responses[statusKey] ?? responses['default'];

  if (!responseSpec) {
    // Status code is not documented — this is a contract failure
    return {
      valid: false,
      contractFailure: true,
      errors: [
        {
          field: 'status',
          category: 'status',
          message: `HTTP ${statusCode} is not documented in the OpenAPI spec for ${method} ${endpoint}.`,
        },
      ],
    };
  }

  // HTTP 204 or any response with no content — body must be empty
  if (statusCode === 204) {
    if (body.trim().length > 0) {
      return {
        valid: false,
        contractFailure: true,
        errors: [
          {
            field: 'body',
            category: 'schema',
            message: 'HTTP 204 response must not have a body.',
          },
        ],
      };
    }
    return { valid: true };
  }

  // If the spec has no content schema for this status, any body (or empty) is acceptable.
  const content = responseSpec.content;
  if (!content || !(content['application/json'] as OpenAPIV3.MediaTypeObject | undefined)?.schema) {
    return { valid: true };
  }

  const rawSchema = (content['application/json'] as OpenAPIV3.MediaTypeObject).schema as Record<
    string,
    unknown
  >;

  // Handle empty body when schema is present
  if (!body.trim()) {
    return {
      valid: false,
      contractFailure: true,
      errors: [
        {
          field: 'body',
          category: 'schema',
          message: 'Response body is empty but the spec requires a JSON body.',
        },
      ],
    };
  }

  // Parse the response JSON
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(body);
  } catch {
    return {
      valid: false,
      contractFailure: false,
      errors: [
        {
          field: 'body',
          category: 'schema',
          message: 'Response body is not valid JSON.',
        },
      ],
    };
  }

  // Normalise OpenAPI 3.0 schema differences before validation
  const schema = normaliseOpenApiSchema(rawSchema, allowExtraFields);

  // Validate with AJV
  const validate = ajv.compile(schema);
  const isValid = validate(parsedBody) as boolean;
  // Ajv caches every compiled schema object forever; each call builds a fresh
  // one, so evict it. `validate.errors` stays readable after eviction.
  ajv.removeSchema(schema);

  if (isValid) {
    return { valid: true };
  }

  const errors: ValidationError[] = (validate.errors ?? []).map((err: ErrorObject) => {
    const field = err.instancePath
      ? err.instancePath.replace(/^\//, '').replace(/\//g, ' -> ')
      : 'root';
    const rule = err.keyword;
    const expected = extractExpected(err);
    const actual = extractActual(err, parsedBody);
    return {
      field,
      category: 'schema',
      message: formatAjvMessage(err),
      rule,
      ...(expected !== undefined ? { expected } : {}),
      ...(actual !== undefined ? { actual } : {}),
    };
  });

  return { valid: false, contractFailure: true, errors };
}

export function validateRequestBody(
  spec: OpenAPI.Document,
  endpoint: string,
  method: string,
  body: unknown
): ValidationError[] {
  const paths = spec.paths as Record<string, Record<string, unknown>> | undefined;
  const path = paths?.[endpoint];
  const operation = path?.[method.toLowerCase()] as OpenAPIV3.OperationObject | undefined;
  const request = operation?.requestBody as OpenAPIV3.RequestBodyObject | undefined;
  const schema = request?.content?.['application/json']?.schema as
    Record<string, unknown> | undefined;
  if (!schema) return [];
  const normalised = normaliseOpenApiSchema(schema);
  const validate = ajv.compile(normalised);
  const bodyIsValid = validate(body);
  ajv.removeSchema(normalised);
  if (bodyIsValid) return [];
  return (validate.errors ?? []).map((err) => {
    const expected = extractExpected(err);
    const actual = extractActual(err, body);
    return {
      field: err.instancePath ? err.instancePath.replace(/^\//, '').replace(/\//g, ' -> ') : 'root',
      category: 'schema' as const,
      message: formatAjvMessage(err),
      rule: err.keyword,
      ...(expected !== undefined ? { expected } : {}),
      ...(actual !== undefined ? { actual } : {}),
    };
  });
}

export function hasRequestBodySchema(
  spec: OpenAPI.Document,
  endpoint: string,
  method: string
): boolean {
  const paths = spec.paths as Record<string, Record<string, unknown>> | undefined;
  const operation = paths?.[endpoint]?.[method.toLowerCase()] as
    OpenAPIV3.OperationObject | undefined;
  const request = operation?.requestBody as OpenAPIV3.RequestBodyObject | undefined;
  return request?.content?.['application/json']?.schema !== undefined;
}

// ---------------------------------------------------------------------------
// OpenAPI 3.0 → JSON Schema normalisation
// ---------------------------------------------------------------------------

/**
 * Recursively converts OpenAPI 3.0-specific keywords to standard JSON Schema
 * so AJV can validate correctly.
 *
 * Key conversions:
 *   - `nullable: true`  →  add `"null"` to `type`
 */
function normaliseOpenApiSchema(
  schema: Record<string, unknown>,
  allowExtraFields = false
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...schema };
  if (
    !allowExtraFields &&
    result['properties'] &&
    result['additionalProperties'] === undefined &&
    !result['allOf'] &&
    !result['anyOf'] &&
    !result['oneOf']
  )
    result['additionalProperties'] = false;

  // Handle nullable
  if (result['nullable'] === true) {
    const existing = result['type'];
    if (typeof existing === 'string') {
      result['type'] = [existing, 'null'];
    } else if (Array.isArray(existing)) {
      if (!existing.includes('null')) {
        result['type'] = [...existing, 'null'];
      }
    } else {
      result['type'] = 'null';
    }
    delete result['nullable'];
  }

  // Recurse into properties
  if (result['properties'] && typeof result['properties'] === 'object') {
    const props = result['properties'] as Record<string, Record<string, unknown>>;
    result['properties'] = Object.fromEntries(
      Object.entries(props).map(([k, v]) => [k, normaliseOpenApiSchema(v, allowExtraFields)])
    );
  }

  // Recurse into items (arrays)
  if (result['items'] && typeof result['items'] === 'object' && !Array.isArray(result['items'])) {
    result['items'] = normaliseOpenApiSchema(
      result['items'] as Record<string, unknown>,
      allowExtraFields
    );
  }

  // Recurse into allOf / anyOf / oneOf
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    const sub = result[keyword];
    if (Array.isArray(sub)) {
      result[keyword] = sub.map((s: unknown) =>
        typeof s === 'object' && s !== null
          ? normaliseOpenApiSchema(s as Record<string, unknown>, allowExtraFields)
          : s
      );
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// AJV error formatting helpers
// ---------------------------------------------------------------------------

function formatAjvMessage(err: ErrorObject): string {
  return err.message ?? 'Validation failed';
}

function extractExpected(err: ErrorObject): string | undefined {
  switch (err.keyword) {
    case 'type': {
      const params = err.params as { type?: string };
      return params.type;
    }
    case 'required': {
      const params = err.params as { missingProperty?: string };
      return params.missingProperty;
    }
    case 'enum': {
      const params = err.params as { allowedValues?: unknown[] };
      return params.allowedValues?.join(' | ');
    }
    case 'format': {
      const params = err.params as { format?: string };
      return params.format;
    }
    case 'pattern': {
      const params = err.params as { pattern?: string };
      return params.pattern;
    }
    case 'minLength':
    case 'maxLength':
    case 'minItems':
    case 'maxItems':
    case 'minimum':
    case 'maximum': {
      const params = err.params as { limit?: number };
      return params.limit !== undefined ? String(params.limit) : undefined;
    }
    case 'additionalProperties': {
      const params = err.params as { additionalProperty?: string };
      return params.additionalProperty;
    }
    default:
      return undefined;
  }
}

/**
 * Keywords whose instancePath points at the containing object rather than the
 * offending value. Showing "object" for a missing property would be noise.
 */
const NO_ACTUAL_KEYWORDS = new Set([
  'required',
  'additionalProperties',
  'unevaluatedProperties',
  'propertyNames',
]);

function extractActual(err: ErrorObject, data: unknown): string | undefined {
  if (NO_ACTUAL_KEYWORDS.has(err.keyword)) return undefined;
  const value = getValueAtPointer(data, err.instancePath);
  if (value === undefined && err.instancePath !== '') return undefined;
  return describeActualValue(value);
}

/** Resolve a JSON Pointer without importing a dependency. */
function getValueAtPointer(data: unknown, pointer: string): unknown {
  if (!pointer) return data;
  const parts = pointer
    .split('/')
    .slice(1)
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));

  let current: unknown = data;
  for (const part of parts) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (current !== null && typeof current === 'object') {
      const record = current as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, part)) return undefined;
      current = record[part];
      continue;
    }
    return undefined;
  }
  return current;
}
