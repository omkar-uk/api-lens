import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';

const parse = (value: unknown) =>
  ConfigSchema.safeParse({ schemaVersion: 1, ...(value as object) });
const messages = (result: ReturnType<typeof parse>) =>
  result.success
    ? ''
    : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(' | ');

describe('testCases section', () => {
  it('has the documented defaults', () => {
    const result = parse({});
    expect(result.success && result.data.testCases).toMatchObject({
      provider: 'custom-metadata',
      object: 'ApiLens_TestCase__mdt',
      query: null,
      where: 'Active__c = true',
      orderBy: 'DeveloperName',
      limit: 500,
      onInvalidRow: 'error',
      onEmpty: 'error',
      saveTo: null,
      fields: { id: 'DeveloperName', body: 'Body__c', responseTimeWarnMs: 'ResponseWarnMs__c' },
    });
  });

  it('applies object name rules per provider', () => {
    expect(parse({ testCases: { object: 'Foo__c' } }).success).toBe(false);
    expect(parse({ testCases: { provider: 'custom-setting', object: 'Foo__c' } }).success).toBe(
      true
    );
    expect(messages(parse({ testCases: { provider: 'custom-setting' } }))).toMatch(/__c/);
  });

  it('requires a single SELECT query for provider soql and rejects it otherwise', () => {
    expect(messages(parse({ testCases: { provider: 'soql' } }))).toMatch(/query is required/);
    expect(parse({ testCases: { provider: 'soql', query: 'SELECT Id FROM X__c' } }).success).toBe(
      true
    );
    expect(messages(parse({ testCases: { provider: 'soql', query: 'DELETE FROM X__c' } }))).toMatch(
      /single SELECT/
    );
    expect(messages(parse({ testCases: { query: 'SELECT Id FROM X__c' } }))).toMatch(/only used/);
  });

  it('bounds limit and validates column names', () => {
    expect(parse({ testCases: { limit: 0 } }).success).toBe(false);
    expect(parse({ testCases: { limit: 5001 } }).success).toBe(false);
    expect(parse({ testCases: { limit: 5000 } }).success).toBe(true);
    expect(parse({ testCases: { fields: { id: 'Owner.Email' } } }).success).toBe(true);
    expect(parse({ testCases: { fields: { id: 'Name; DROP' } } }).success).toBe(false);
    expect(parse({ testCases: { fields: { unknown: 'X__c' } } }).success).toBe(false);
  });

  it('rejects statement separators in where and orderBy', () => {
    expect(parse({ testCases: { where: 'A = 1; B = 2' } }).success).toBe(false);
    expect(parse({ testCases: { orderBy: 'Name; x' } }).success).toBe(false);
  });

  it('checks the merged section inside profiles', () => {
    expect(messages(parse({ profiles: { p: { testCases: { provider: 'soql' } } } }))).toMatch(
      /profiles\.p\.testCases\.query/
    );
    expect(
      parse({
        profiles: { p: { testCases: { provider: 'soql', query: 'SELECT Id FROM X__c' } } },
      }).success
    ).toBe(true);
  });

  it('adds validation.failOnUntested (default false)', () => {
    const result = parse({});
    expect(result.success && result.data.validation.failOnUntested).toBe(false);
    expect(parse({ validation: { failOnUntested: true } }).success).toBe(true);
  });
});
