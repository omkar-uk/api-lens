/**
 * salesforce/client.ts
 *
 * Handles Salesforce communication:
 * - Executes SOQL queries and retrieves fixture values.
 * - Fills path variables from fixture values.
 * - Substitutes fixture values into request body templates.
 * - Calls Apex REST endpoints with the correct method and body.
 */

import { z } from 'zod';
import { redactSecrets } from '../report/sanitize.js';

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------

const FixtureConfigSchema = z.object({
  soql: z.string().trim().min(1),
  field: z.string().trim().min(1),
});

const SalesforceRecordSchema = z
  .object({
    attributes: z
      .object({
        type: z.string(),
        url: z.string(),
      })
      .optional(),
  })
  .loose();

const QueryResultSchema = z.object({
  totalSize: z.number().int().nonnegative(),
  done: z.boolean(),
  records: z.array(SalesforceRecordSchema),
  nextRecordsUrl: z.string().optional(),
});

const SalesforceClientConfigSchema = z.object({
  accessToken: z.string().trim().min(1),
  instanceUrl: z.url(),
  apiVersion: z.string().regex(/^\d+\.\d+$/, {
    message: 'API version must follow the format XX.X',
  }),
  timeoutMs: z.number().int().positive().default(30_000),
  retries: z.number().int().min(0).max(5).default(0),
});

const ApexRestConfigSchema = z.object({
  instanceUrl: z
    .url()
    .refine((url) => new URL(url).protocol === 'https:', 'Instance URL must use HTTPS'),
  endpoint: z.string().startsWith('/'),
  method: z.enum(['GET', 'PUT', 'POST', 'DELETE']),
  accessToken: z.string().trim().min(1),
  body: z.record(z.string(), z.unknown()).optional(),
  timeoutMs: z.number().int().positive().default(30_000),
  retries: z.number().int().min(0).max(5).default(0),
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type FixtureConfig = z.infer<typeof FixtureConfigSchema>;
export type SalesforceRecord = z.infer<typeof SalesforceRecordSchema>;
export type QueryResult = z.infer<typeof QueryResultSchema>;
export type SalesforceClientConfig = z.infer<typeof SalesforceClientConfigSchema>;
export type ApexRestConfig = z.infer<typeof ApexRestConfigSchema>;

export interface ApexRestResponse {
  statusCode: number;
  body: string;
  responseTime: number;
  apiUsage?: { used: number; limit: number };
}

export interface FixtureQueryExecution {
  fixture: string;
  query: string;
  elapsedMs: number;
  rows?: number;
  completed: boolean;
}

/** An HTTP failure from Salesforce that keeps its status code (message unchanged). */
export class SalesforceHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'SalesforceHttpError';
  }
}

// ---------------------------------------------------------------------------
// NoTestDataError
// ---------------------------------------------------------------------------

export class NoTestDataError extends Error {
  constructor(
    public readonly varName: string,
    public readonly soql: string
  ) {
    super(`No test data found for fixture '${varName}': SOQL query returned 0 records.`);
    this.name = 'NoTestDataError';
  }
}

// ---------------------------------------------------------------------------
// Fixture Retrieval
// ---------------------------------------------------------------------------

/**
 * Runs each SOQL query in `fixturesConfig`, extracts the specified field from the
 * first returned record, and returns a map of fixture name → scalar value.
 *
 * @throws {NoTestDataError} if any SOQL query returns zero records.
 * @throws {Error} for HTTP failures, invalid JSON, or missing/invalid fields.
 */
export async function fetchFixtures(
  fixturesConfig: Record<string, FixtureConfig>,
  clientConfig: SalesforceClientConfig,
  onRetry?: (attempt: number) => void,
  onQuery?: (execution: FixtureQueryExecution) => void
): Promise<Record<string, string>> {
  const config = SalesforceClientConfigSchema.parse(clientConfig);
  const fixtures = z.record(z.string(), FixtureConfigSchema).parse(fixturesConfig);

  const { accessToken, instanceUrl, apiVersion, timeoutMs } = config;
  const baseUrl = new URL(instanceUrl);

  if (baseUrl.protocol !== 'https:') {
    throw new Error('Salesforce instance URL must use HTTPS.');
  }

  const results: Record<string, string> = {};

  for (const [varName, fixture] of Object.entries(fixtures)) {
    const { soql, field } = fixture;
    const startedAt = performance.now();
    let rowCount: number | undefined;
    let completed = false;
    try {
      const url = new URL(`/services/data/v${apiVersion}/query`, baseUrl.origin);
      url.searchParams.set('q', soql);

      const response = await retryNetwork(
        () =>
          fetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(timeoutMs),
          }),
        config.retries,
        onRetry
      );

      if (!response.ok) {
        const errorBody = await response.text();
        throw new SalesforceHttpError(
          `SOQL query failed for fixture '${varName}'. HTTP ${response.status}: ${redactSecrets(errorBody)}`,
          response.status
        );
      }

      let queryResult: QueryResult;
      try {
        const responseBody: unknown = await response.json();
        queryResult = QueryResultSchema.parse(responseBody);
        rowCount = queryResult.totalSize;
        completed = true;
      } catch (error: unknown) {
        if (error instanceof z.ZodError) {
          throw new Error(
            `Invalid Salesforce query response for fixture '${varName}': ` +
              redactSecrets(z.prettifyError(error)),
            { cause: error }
          );
        }
        throw new Error(`Salesforce returned invalid JSON for fixture '${varName}'.`, {
          cause: error,
        });
      }

      if (queryResult.totalSize === 0) {
        throw new NoTestDataError(varName, soql);
      }

      if (queryResult.records.length === 0) {
        throw new Error(
          `Salesforce reported ${queryResult.totalSize} records but returned none for fixture '${varName}'.`
        );
      }

      const firstRecord = queryResult.records[0];
      if (!firstRecord) {
        throw new Error(`No records available for fixture '${varName}'.`);
      }

      if (!Object.prototype.hasOwnProperty.call(firstRecord, field)) {
        throw new Error(
          `Field '${field}' not found in SOQL result for fixture '${varName}'. ` +
            `Available fields: ${Object.keys(firstRecord).join(', ')}`
        );
      }

      const value = firstRecord[field];
      if (
        value === null ||
        value === undefined ||
        (typeof value !== 'string' && typeof value !== 'number')
      ) {
        throw new Error(`Field '${field}' returned an invalid value for fixture '${varName}'.`);
      }

      const stringValue = String(value);
      if (!stringValue.trim()) {
        throw new Error(`Field '${field}' returned an empty value for fixture '${varName}'.`);
      }

      results[varName] = stringValue;
    } finally {
      onQuery?.({
        fixture: varName,
        query: soql,
        elapsedMs: performance.now() - startedAt,
        ...(rowCount !== undefined ? { rows: rowCount } : {}),
        completed,
      });
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Paged record queries (test case rows)
// ---------------------------------------------------------------------------

/** What to fetch: a first page by SOQL, or a follow-up page by `nextRecordsUrl`. */
export type QueryPageRequest = { soql: string } | { nextRecordsUrl: string };

/**
 * Fetches one page of query results. The first page uses the REST query
 * endpoint; later pages follow the `nextRecordsUrl` Salesforce returned, which
 * must stay on the instance and under `/services/data/`. Uses the same timeout,
 * network retry and error handling as fixture queries; HTTP failures keep their
 * status (401 lets the caller refresh the session).
 */
export async function queryPage(
  clientConfig: SalesforceClientConfig,
  request: QueryPageRequest,
  onRetry?: (attempt: number) => void
): Promise<QueryResult> {
  const config = SalesforceClientConfigSchema.parse(clientConfig);
  const baseUrl = new URL(config.instanceUrl);
  if (baseUrl.protocol !== 'https:') throw new Error('Salesforce instance URL must use HTTPS.');

  let url: URL;
  if ('soql' in request) {
    url = new URL(`/services/data/v${config.apiVersion}/query`, baseUrl.origin);
    url.searchParams.set('q', request.soql);
  } else {
    url = new URL(request.nextRecordsUrl, baseUrl.origin);
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith('/services/data/'))
      throw new Error('Salesforce returned an unexpected nextRecordsUrl; refusing to follow it.');
  }

  const response = await retryNetwork(
    () =>
      fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${config.accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(config.timeoutMs),
      }),
    config.retries,
    onRetry
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw new SalesforceHttpError(
      `Salesforce query failed. HTTP ${response.status}: ${redactSecrets(errorBody)}`,
      response.status
    );
  }

  try {
    return QueryResultSchema.parse(await response.json());
  } catch (error: unknown) {
    if (error instanceof z.ZodError)
      throw new Error(
        `Invalid Salesforce query response: ${redactSecrets(z.prettifyError(error))}`,
        { cause: error }
      );
    throw new Error('Salesforce returned invalid JSON for the query.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Path variable substitution
// ---------------------------------------------------------------------------

/**
 * Replaces `{varName}` placeholders in an endpoint path with URL-encoded
 * fixture values.
 *
 * @throws {Error} if any placeholder has no corresponding fixture value.
 */
export function fillPathVariables(endpoint: string, fixtures: Record<string, string>): string {
  return endpoint.replace(/\{([^{}]+)\}/g, (_, variable: string) => {
    const value = fixtures[variable];
    if (value === undefined) {
      throw new Error(`Missing fixture value for path parameter '${variable}'.`);
    }
    return encodeURIComponent(value);
  });
}

// ---------------------------------------------------------------------------
// Request body fixture substitution
// ---------------------------------------------------------------------------

/**
 * Recursively walks a plain-object body template, replacing any string values
 * that match `{fixtureName}` patterns with the corresponding fixture value.
 *
 * Values not matching any placeholder are returned as-is.
 * Non-string primitives and nested objects/arrays are handled recursively.
 *
 * @throws {Error} if a `{placeholder}` has no corresponding fixture value.
 */
export function fillBodyVariables(
  body: Record<string, unknown>,
  fixtures: Record<string, string>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).map(([key, value]) => [key, substituteValue(value, fixtures)])
  );
}

function substituteValue(value: unknown, fixtures: Record<string, string>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{([^{}]+)\}/g, (_, variable: string) => {
      const fixture = fixtures[variable];
      if (fixture === undefined) {
        throw new Error(`Missing fixture value for body placeholder '{${variable}}'.`);
      }
      return fixture;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => substituteValue(item, fixtures));
  }
  if (value !== null && typeof value === 'object') {
    return fillBodyVariables(value as Record<string, unknown>, fixtures);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Apex REST endpoint call
// ---------------------------------------------------------------------------

/**
 * Calls an Apex REST endpoint and returns the status code, response body text,
 * and elapsed time in milliseconds.
 *
 * HTTP error responses (4xx, 5xx) are preserved and returned — they are not
 * thrown as exceptions. Only network/timeout failures throw.
 */
export async function callApexRest(
  apexConfig: ApexRestConfig,
  onRetry?: (attempt: number) => void
): Promise<ApexRestResponse> {
  const config = ApexRestConfigSchema.parse(apexConfig);

  const url = new URL(config.endpoint, config.instanceUrl);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.accessToken}`,
    Accept: 'application/json',
  };

  let requestBody: string | undefined;
  if (config.body !== undefined) {
    requestBody = JSON.stringify(config.body);
    headers['Content-Type'] = 'application/json';
  }

  const start = performance.now();

  let rawResponse: Response;
  try {
    rawResponse = await retryNetwork(
      () =>
        fetch(url, {
          method: config.method,
          headers,
          ...(requestBody !== undefined ? { body: requestBody } : {}),
          signal: AbortSignal.timeout(config.timeoutMs),
        }),
      config.method === 'GET' ? config.retries : 0,
      onRetry
    );
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`Request to ${url.toString()} timed out after ${config.timeoutMs} ms.`, {
        cause: error,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Network error calling ${url.toString()}: ${redactSecrets(message)}`, {
      cause: error,
    });
  }

  const responseTime = performance.now() - start;
  const body = await rawResponse.text();
  const apiUsage = parseApiUsageHeader(rawResponse.headers?.get('Sforce-Limit-Info') ?? null);

  return {
    statusCode: rawResponse.status,
    body,
    responseTime,
    ...(apiUsage ? { apiUsage } : {}),
  };
}

function parseApiUsageHeader(value: string | null): { used: number; limit: number } | undefined {
  if (!value) return undefined;
  const match = /(?:^|[;,])\s*api-usage\s*=\s*(\d+)\s*\/\s*(\d+)/i.exec(value);
  if (!match) return undefined;
  const used = Number(match[1]);
  const limit = Number(match[2]);
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || limit <= 0) return undefined;
  return { used, limit };
}

async function retryNetwork<T>(
  request: () => Promise<T>,
  retries: number,
  onRetry?: (attempt: number) => void
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      if (attempt >= retries) throw error;
      onRetry?.(attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, Math.min(250 * 2 ** attempt, 2000)));
    }
  }
}
