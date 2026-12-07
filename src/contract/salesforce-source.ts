/**
 * contract/salesforce-source.ts
 *
 * `contracts.source: salesforce`: reads test case rows from the org and turns
 * each one into a `ResolvedContract`.
 *
 * Rows are untrusted data. Every row is validated with the same
 * `ContractSchema` that checks contract files, JSON text columns are parsed
 * with `parseStrictJson` (size cap, no duplicate or prototype keys), and every
 * string that came from the org is passed through `safeDiagnostic` before it
 * appears in a message.
 */

import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { RuntimeConfig } from '../config/resolve.js';
import type { TestCasesConfig } from '../config/schema.js';
import { checkSafeSelect } from '../config/soql.js';
import { safeDiagnostic } from '../report/sanitize.js';
import {
  queryPage,
  type QueryPageRequest,
  type QueryResult,
  type SalesforceClientConfig,
} from '../salesforce/client.js';
import { ContractSchema } from './schema.js';
import { isSessionExpired, type SessionHolder } from './session.js';
import { buildTestCaseQuery } from './sf-query.js';
import { parseStrictJson, StrictJsonError } from './strict-json.js';
import type { ResolvedContract } from './types.js';

/** Largest JSON text accepted from a `body` or `fixtures` column. */
export const MAX_JSON_COLUMN_BYTES = 256 * 1024;
export const APEX_REST_PREFIX = '/services/apexrest/';

const MAX_PAGES = 1000;

type SalesforceRow = Record<string, unknown>;

/** A row that could not become a contract and is reported as a tool error. */
export interface RowFailure {
  /** Work item name, `sf:<object>/<id>`. */
  id: string;
  message: string;
}

export interface RowConversion {
  contracts: ResolvedContract[];
  failures: RowFailure[];
  warnings: string[];
  /** Rows dropped because their active flag is false. */
  inactive: number;
}

export interface RowConversionOptions {
  testCases: Pick<TestCasesConfig, 'object' | 'fields' | 'onInvalidRow'>;
  /** Spec used when a row has no spec value (the single `generate.specs` file). */
  defaultSpec?: string;
  /** Mirrors `fixtures.requireLimit`. */
  requireLimit?: boolean;
  /** Base directory for resolving a row's spec path. Defaults to the cwd. */
  cwd?: string;
}

export class SalesforceSourceError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SalesforceSourceError';
  }
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

export type FetchPage = (
  config: SalesforceClientConfig,
  request: QueryPageRequest,
  onRetry?: (attempt: number) => void
) => Promise<QueryResult>;

export interface FetchRowsInput {
  config: Pick<RuntimeConfig, 'testCases' | 'org' | 'run'>;
  sessionHolder: SessionHolder;
  /** Replaceable in tests; defaults to the REST query endpoint. */
  fetchPage?: FetchPage;
  onNote?: (message: string) => void;
}

/**
 * Runs the test case query with the shared session and follows `nextRecordsUrl`
 * until the result is complete. More rows than `testCases.limit` is an error,
 * never a silent cut-off. An expired session is refreshed once per page.
 */
export async function fetchTestCaseRows(input: FetchRowsInput): Promise<SalesforceRow[]> {
  const { config, sessionHolder } = input;
  const { testCases } = config;
  const fetchPage = input.fetchPage ?? queryPage;
  const soql = buildTestCaseQuery(testCases);
  input.onNote?.(`Reading test cases from Salesforce: ${safeDiagnostic(soql)}`);

  const clientConfig = (session: {
    accessToken: string;
    instanceUrl: string;
    apiVersion: string;
  }) =>
    ({
      accessToken: session.accessToken,
      instanceUrl: session.instanceUrl,
      apiVersion: session.apiVersion,
      timeoutMs: config.org.timeoutMs,
      retries: config.run.retries,
    }) satisfies SalesforceClientConfig;
  const onRetry = (attempt: number): void =>
    input.onNote?.(`Retrying test case request (attempt ${attempt})`);

  const page = async (request: QueryPageRequest): Promise<QueryResult> => {
    const session = sessionHolder.current() ?? (await sessionHolder.get(input.onNote));
    try {
      return await fetchPage(clientConfig(session), request, onRetry);
    } catch (error) {
      if (!isSessionExpired(error)) throw error;
      const fresh = await sessionHolder.refresh(session.accessToken);
      return fetchPage(clientConfig(fresh), request, onRetry);
    }
  };

  const rows: SalesforceRow[] = [];
  const visited = new Set<string>();
  let request: QueryPageRequest = { soql };
  try {
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const result = await page(request);
      for (const record of result.records) {
        const row: SalesforceRow = { ...record };
        delete row['attributes'];
        rows.push(row);
      }
      if (rows.length > testCases.limit) throw truncationError(testCases.limit);
      const next = result.nextRecordsUrl;
      if (result.done || next === undefined) return rows;
      if (visited.has(next))
        throw new SalesforceSourceError('Salesforce returned the same page twice.');
      visited.add(next);
      request = { nextRecordsUrl: next };
    }
  } catch (error) {
    if (error instanceof SalesforceSourceError) throw error;
    throw new SalesforceSourceError(
      `Could not read test cases from Salesforce: ${safeDiagnostic(
        error instanceof Error ? error.message : String(error)
      )}`,
      { cause: error }
    );
  }
  throw new SalesforceSourceError(
    `Salesforce returned more than ${MAX_PAGES} pages of test cases; narrow testCases.where.`
  );
}

function truncationError(limit: number): SalesforceSourceError {
  return new SalesforceSourceError(
    `Salesforce has more than ${limit} test cases; refusing to run a partial set. ` +
      'Raise testCases.limit (maximum 5000) or narrow testCases.where.'
  );
}

// ---------------------------------------------------------------------------
// Row -> contract
// ---------------------------------------------------------------------------

/** Reads a column by name or `Relationship.Field` path, matching keys case-insensitively. */
export function readColumn(row: SalesforceRow, path: string): unknown {
  let current: unknown = row;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    const record = current as Record<string, unknown>;
    const key = Object.hasOwn(record, segment)
      ? segment
      : Object.keys(record).find((candidate) => candidate.toLowerCase() === segment.toLowerCase());
    if (key === undefined) return undefined;
    current = record[key];
  }
  return current;
}

class RowProblem extends Error {
  constructor(
    readonly column: string,
    problem: string
  ) {
    super(problem);
  }
}

/**
 * Converts rows to contracts, applying `onInvalidRow`: `error` collects a
 * `RowFailure` (exit code 2 for that row only), `warn` records a warning and
 * skips the row, `skip` drops it silently. Rows with a false active flag are
 * dropped before validation.
 */
export function contractsFromRows(
  rows: readonly SalesforceRow[],
  options: RowConversionOptions
): RowConversion {
  const { object, fields, onInvalidRow } = options.testCases;
  const result: RowConversion = { contracts: [], failures: [], warnings: [], inactive: 0 };
  const seen = new Set<string>();
  // Work item names must stay unique: a failure never reuses the id of a contract
  // (for example the second row of a duplicate pair).
  const usedNames = new Set<string>();

  rows.forEach((row, index) => {
    const recordId = textOrUndefined(readColumn(row, 'Id'));
    const idValue = textOrUndefined(readColumn(row, fields.id))?.trim();
    const label = describeRecord(object, recordId, idValue, index);
    const name = `sf:${safeDiagnostic(object)}/${safeDiagnostic(idValue || recordId || `#${index + 1}`)}`;

    if (fields.active !== null && isInactive(readColumn(row, fields.active))) {
      result.inactive += 1;
      return;
    }

    try {
      if (!idValue) throw new RowProblem(fields.id, 'is empty; every test case needs an id');
      if (seen.has(name))
        throw new RowProblem(
          fields.id,
          `value "${safeDiagnostic(idValue)}" is used by more than one row`
        );
      seen.add(name);

      const contract = rowToContract(row, options, label);
      const resolved: ResolvedContract = {
        id: name,
        caseName: safeDiagnostic(idValue),
        origin: {
          kind: 'salesforce',
          detail: object,
          ...(recordId !== undefined ? { recordId } : {}),
        },
        contract: contract.contract,
        specPath: resolve(options.cwd ?? process.cwd(), contract.contract.spec),
        tags: contract.tags,
        warnings: [],
      };
      usedNames.add(name);
      result.contracts.push(resolved);
    } catch (error) {
      const problem =
        error instanceof RowProblem
          ? `${label}: field ${error.column} ${error.message}`
          : `${label}: ${error instanceof Error ? error.message : String(error)}`;
      const message = safeDiagnostic(`Salesforce test case ${problem}`);
      if (onInvalidRow === 'error') {
        const id = usedNames.has(name) ? `${name} (row ${index + 1})` : name;
        usedNames.add(id);
        result.failures.push({ id, message });
      } else if (onInvalidRow === 'warn') result.warnings.push(`${message}. The row was skipped.`);
    }
  });

  return result;
}

function describeRecord(
  object: string,
  recordId: string | undefined,
  idValue: string | undefined,
  index: number
): string {
  const parts = [`${object} record`];
  parts.push(recordId ?? (idValue ? `"${idValue}"` : `#${index + 1}`));
  if (recordId !== undefined && idValue) parts.push(`("${idValue}")`);
  return parts.join(' ');
}

interface RowContract {
  contract: z.infer<typeof ContractSchema>;
  tags: string[];
}

function rowToContract(
  row: SalesforceRow,
  options: RowConversionOptions,
  label: string
): RowContract {
  const { fields } = options.testCases;
  const raw: Record<string, unknown> = {};

  const spec = textColumn(row, fields.spec) ?? options.defaultSpec;
  if (spec === undefined || spec === '')
    throw new RowProblem(
      fields.spec,
      'is empty and no single OpenAPI file is configured in generate.specs to fall back to'
    );
  assertSpecInsideWorkingDirectory(spec, fields.spec, options.cwd ?? process.cwd());
  raw['spec'] = spec;

  const endpoint = textColumn(row, fields.endpoint);
  if (endpoint === undefined || !endpoint.startsWith(APEX_REST_PREFIX))
    throw new RowProblem(fields.endpoint, `must start with ${APEX_REST_PREFIX}`);
  raw['endpoint'] = endpoint;

  const method = textColumn(row, fields.method);
  if (method === undefined) throw new RowProblem(fields.method, 'is empty');
  raw['method'] = method.toUpperCase();

  const status = readColumn(row, fields.expectedStatus);
  if (status !== null && status !== undefined && status !== '') {
    const code =
      typeof status === 'string' && /^\d+$/.test(status.trim()) ? Number(status) : status;
    if (typeof code !== 'number' || !Number.isInteger(code) || code < 100 || code > 599)
      throw new RowProblem(fields.expectedStatus, 'must be an HTTP status code such as 200');
    raw['expectedStatus'] = code;
  }

  const body = jsonColumn(row, fields.body);
  if (body !== undefined) raw['body'] = requireObject(body, fields.body);

  const fixtures = jsonColumn(row, fields.fixtures);
  if (fixtures !== undefined) raw['fixtures'] = requireObject(fixtures, fields.fixtures);

  const warn = readColumn(row, fields.responseTimeWarnMs);
  if (warn !== null && warn !== undefined && warn !== '') {
    const value = typeof warn === 'string' && /^\d+$/.test(warn.trim()) ? Number(warn) : warn;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0)
      throw new RowProblem(fields.responseTimeWarnMs, 'must be a positive whole number');
    raw['thresholds'] = { responseTimeMs: { warn: value } };
  }

  const tags = parseTags(textColumn(row, fields.tags));

  const parsed = ContractSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const key = issue?.path[0];
    const column =
      typeof key === 'string' && key in fields ? fields[key as keyof typeof fields] : undefined;
    const where = issue?.path.join('.') ?? '';
    throw new RowProblem(
      column ?? (where || 'contract'),
      `is invalid${where && column !== undefined ? ` (${where})` : ''}: ${issue?.message ?? 'does not match the contract schema'}`
    );
  }

  // Fixture SOQL from an org is checked like any other fixture query.
  for (const [fixtureName, fixture] of Object.entries(parsed.data.fixtures)) {
    const problem = checkSafeSelect(fixture.soql, { requireLimit: options.requireLimit !== false });
    if (problem)
      throw new RowProblem(fields.fixtures, `fixture "${fixtureName}" ${problem} (${label})`);
  }

  return { contract: parsed.data, tags };
}

/**
 * A spec path read from the org is untrusted: it must be a relative or absolute
 * file path inside the working directory, never a URL (the OpenAPI loader would
 * fetch it) or a path that leaves the checkout.
 */
function assertSpecInsideWorkingDirectory(spec: string, column: string, cwd: string): void {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) && !/^[a-z]:[\\/]/i.test(spec))
    throw new RowProblem(column, 'must be a file path, not a URL');
  const fromCwd = relative(cwd, resolve(cwd, spec));
  if (fromCwd === '' || fromCwd === '..' || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd))
    throw new RowProblem(column, 'must point to a file inside the working directory');
}

function textOrUndefined(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

function textColumn(row: SalesforceRow, column: string): string | undefined {
  const value = readColumn(row, column);
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw new RowProblem(column, 'must be text');
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function jsonColumn(row: SalesforceRow, column: string): unknown {
  const value = readColumn(row, column);
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw new RowProblem(column, 'must be JSON text');
  if (value.trim() === '') return undefined;
  try {
    return parseStrictJson(value, { maxBytes: MAX_JSON_COLUMN_BYTES });
  } catch (error) {
    if (error instanceof StrictJsonError) throw new RowProblem(column, error.message);
    throw error;
  }
}

function requireObject(value: unknown, column: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new RowProblem(column, 'must be a JSON object');
  return value as Record<string, unknown>;
}

function parseTags(value: string | undefined): string[] {
  if (value === undefined) return [];
  return [
    ...new Set(
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== '')
    ),
  ];
}

function isInactive(value: unknown): boolean {
  if (value === false || value === 0) return true;
  return typeof value === 'string' && /^\s*(false|0|no|n)\s*$/i.test(value);
}

// ---------------------------------------------------------------------------
// Whole source
// ---------------------------------------------------------------------------

export interface SalesforceSourceInput extends FetchRowsInput {
  config: Pick<RuntimeConfig, 'testCases' | 'org' | 'run' | 'fixtures'>;
  defaultSpec?: string;
  cwd?: string;
}

/**
 * Fetches the rows and converts them. Zero usable contracts follow
 * `testCases.onEmpty`: `error` throws, `warn` adds a warning.
 */
export async function loadSalesforceContracts(
  input: SalesforceSourceInput
): Promise<RowConversion> {
  const { testCases } = input.config;
  const rows = await fetchTestCaseRows(input);
  const conversion = contractsFromRows(rows, {
    testCases,
    requireLimit: input.config.fixtures.requireLimit,
    ...(input.defaultSpec !== undefined ? { defaultSpec: input.defaultSpec } : {}),
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
  });

  if (conversion.contracts.length === 0 && conversion.failures.length === 0) {
    const message =
      rows.length === 0
        ? `Salesforce returned no test cases from ${testCases.object}.`
        : `Salesforce returned ${rows.length} row(s) from ${testCases.object}, but none is a usable test case` +
          (conversion.inactive > 0 ? ` (${conversion.inactive} inactive)` : '') +
          '.';
    if (testCases.onEmpty === 'error') throw new SalesforceSourceError(message);
    conversion.warnings.push(message);
  }
  return conversion;
}
