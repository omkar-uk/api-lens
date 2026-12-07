/**
 * contract/sf-query.ts
 *
 * Builds the SOQL statement that reads Salesforce-hosted test cases
 * (`contracts.source: salesforce`). Pure: no network, no I/O.
 *
 * Column names come only from the validated `testCases.fields` mapping, and
 * every query, built or user-written, passes the same read-only SELECT checks
 * as fixture SOQL (see config/soql.ts).
 */

import {
  COLUMN_PATH_RE,
  CUSTOM_METADATA_OBJECT_RE,
  CUSTOM_SETTING_OBJECT_RE,
  type TestCasesConfig,
} from '../config/schema.js';
import { checkSafeSelect, checkSoqlFragment, stripSoqlComments } from '../config/soql.js';

export class UnsafeSoqlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeSoqlError';
  }
}

/**
 * Throws `UnsafeSoqlError` unless `soql` is a single read-only SELECT with a
 * LIMIT clause. Returns the query with comments removed and whitespace trimmed.
 */
export function assertSafeSelect(soql: string): string {
  const problem = checkSafeSelect(soql, { requireLimit: true });
  if (problem !== undefined) throw new UnsafeSoqlError(`Unsafe SOQL query: it ${problem}.`);
  return stripSoqlComments(soql).trim();
}

/** Subset of `TestCasesConfig` the builder reads. */
export type TestCaseQueryConfig = Pick<
  TestCasesConfig,
  'provider' | 'object' | 'query' | 'where' | 'orderBy' | 'limit' | 'fields'
>;

/** Distinct, validated column paths from the `fields` mapping, in mapping order. */
export function testCaseColumns(fields: TestCaseQueryConfig['fields']): string[] {
  const columns: string[] = [];
  for (const column of Object.values(fields)) {
    if (column === null || column === undefined) continue;
    if (!COLUMN_PATH_RE.test(column))
      throw new UnsafeSoqlError(
        `testCases.fields column "${column}" must be a field API name or a Relationship.Field path`
      );
    if (!columns.includes(column)) columns.push(column);
  }
  return columns;
}

/**
 * Returns the SOQL that reads the test cases.
 *
 * - `custom-metadata` / `custom-setting`:
 *   `SELECT <columns> FROM <object> [WHERE ...] [ORDER BY ...] LIMIT <limit + 1>`.
 *   One row more than `limit` is requested so a table larger than the limit is
 *   reported as truncated instead of being silently cut off.
 * - `soql`: the user's `query`, validated and returned with comments removed.
 */
export function buildTestCaseQuery(config: TestCaseQueryConfig): string {
  if (config.provider === 'soql') {
    if (config.query === null || config.query.trim() === '')
      throw new UnsafeSoqlError('testCases.query is required when testCases.provider is "soql"');
    return assertSafeSelect(config.query);
  }

  const objectPattern =
    config.provider === 'custom-metadata' ? CUSTOM_METADATA_OBJECT_RE : CUSTOM_SETTING_OBJECT_RE;
  if (!objectPattern.test(config.object))
    throw new UnsafeSoqlError(
      `testCases.object "${config.object}" is not a valid ${
        config.provider === 'custom-metadata'
          ? 'custom metadata type (__mdt)'
          : 'custom setting (__c)'
      } API name`
    );

  const parts = [`SELECT ${testCaseColumns(config.fields).join(', ')} FROM ${config.object}`];
  if (config.where !== null) parts.push(`WHERE ${checkedFragment('where', config.where)}`);
  if (config.orderBy !== null) parts.push(`ORDER BY ${checkedFragment('orderBy', config.orderBy)}`);
  parts.push(`LIMIT ${config.limit + 1}`);
  return assertSafeSelect(parts.join(' '));
}

function checkedFragment(name: 'where' | 'orderBy', value: string): string {
  const problem = checkSoqlFragment(value);
  if (problem !== undefined) throw new UnsafeSoqlError(`testCases.${name} ${problem}`);
  return value.trim();
}
