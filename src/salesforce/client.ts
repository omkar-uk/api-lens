/**
 * salesforce/client.ts
 *
 * Handles Salesforce communication:
 * - Executes SOQL queries.
 * - Validates Salesforce API responses.
 * - Retrieves fixture values.
 */

import { z } from 'zod';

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
});

export type FixtureConfig = z.infer<typeof FixtureConfigSchema>;

export type SalesforceRecord = z.infer<typeof SalesforceRecordSchema>;

export type QueryResult = z.infer<typeof QueryResultSchema>;

export type SalesforceClientConfig = z.infer<typeof SalesforceClientConfigSchema>;

// --------------------------------------------------
// Fixture Retrieval
// --------------------------------------------------

export async function fetchFixtures(
  fixturesConfig: Record<string, FixtureConfig>,
  clientConfig: SalesforceClientConfig
): Promise<Record<string, string>> {
  // Validate client configuration.
  const config = SalesforceClientConfigSchema.parse(clientConfig);

  // Validate fixture configuration.
  const fixtures = z.record(z.string(), FixtureConfigSchema).parse(fixturesConfig);

  const { accessToken, instanceUrl, apiVersion } = config;

  const baseUrl = new URL(instanceUrl);

  if (baseUrl.protocol !== 'https:') {
    throw new Error('Salesforce instance URL must use HTTPS.');
  }

  const results: Record<string, string> = {};

  for (const [varName, fixture] of Object.entries(fixtures)) {
    const { soql, field } = fixture;

    // Build SOQL query URL.
    const url = new URL(`/services/data/v${apiVersion}/query`, baseUrl.origin);

    url.searchParams.set('q', soql);

    // Execute SOQL query.
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(30_000),
    });

    // Handle Salesforce HTTP errors.
    if (!response.ok) {
      const errorBody = await response.text();

      throw new Error(
        `SOQL query failed for fixture '${varName}'. ` + `HTTP ${response.status}: ${errorBody}`
      );
    }

    // Parse and validate Salesforce response.
    let queryResult: QueryResult;

    try {
      const responseBody: unknown = await response.json();

      queryResult = QueryResultSchema.parse(responseBody);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new Error(
          `Invalid Salesforce query response for fixture '${varName}': ` + z.prettifyError(error)
        );
      }

      throw new Error(`Salesforce returned invalid JSON for fixture '${varName}'.`);
    }

    // Check whether Salesforce returned records.
    if (queryResult.totalSize === 0) {
      throw new NoTestDataError(varName, soql);
    }

    if (queryResult.records.length === 0) {
      throw new Error(
        `Salesforce reported ${queryResult.totalSize} records ` +
          `but returned no records for fixture '${varName}'.`
      );
    }

    // Extract the requested field from the first record.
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

    // Only scalar values are allowed as path parameters.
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
  }

  return results;
}

// --------------------------------------------------
// Custom Errors
// --------------------------------------------------

export class NoTestDataError extends Error {
  constructor(
    public readonly varName: string,
    public readonly soql: string
  ) {
    super(`No test data found for fixture '${varName}': ` + `SOQL query returned 0 records.`);

    this.name = 'NoTestDataError';
  }
}
