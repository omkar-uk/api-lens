/**
 * test/fixture-cache.test.ts
 *
 * Covers Task 05: per-run fixture SOQL query caching.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OpenAPI } from 'openapi-types';

vi.mock('../src/config/yaml-loader.js', () => ({ loadYaml: vi.fn() }));
vi.mock('../src/spec/loader.js', () => ({ loadOpenAPISpec: vi.fn() }));
vi.mock('../src/auth/jwt.js', () => ({
  loadAuthOptionsFromEnv: vi.fn(),
  getAuthCredentials: vi.fn(),
}));
vi.mock('../src/salesforce/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/salesforce/client.js')>();
  return { ...actual, fetchFixtures: vi.fn(), callApexRest: vi.fn() };
});

import { validateCommand } from '../src/commands/validate.js';
import { buildContractWorkItems } from '../src/contract/work-items.js';
import { ConfigSchema } from '../src/config/schema.js';
import { loadYaml } from '../src/config/yaml-loader.js';
import { loadOpenAPISpec } from '../src/spec/loader.js';
import { getAuthCredentials, loadAuthOptionsFromEnv } from '../src/auth/jwt.js';
import { callApexRest, fetchFixtures, NoTestDataError } from '../src/salesforce/client.js';
import { fetchSoqlFixtures } from '../src/pipeline/steps/salesforce.js';
import { SkipPipelineError } from '../src/pipeline/runner.js';
import { ExitCode } from '../src/constants.js';

const SPEC: OpenAPI.Document = {
  openapi: '3.0.3',
  info: { title: 'Test', version: '1.0.0' },
  paths: {
    '/services/apexrest/contacts': {
      post: {
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: { id: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
  },
} as unknown as OpenAPI.Document;

const CONTRACT_WITH_CASES = {
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
  fixtures: {
    contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' },
  },
  body: { id: '{contactId}', firstName: 'Arvind' },
  cases: [{ name: 'first' }, { name: 'second', patch: { set: { firstName: 'Priya' } } }],
};

function setupDefaults() {
  vi.mocked(loadYaml).mockResolvedValue(CONTRACT_WITH_CASES);
  vi.mocked(loadOpenAPISpec).mockResolvedValue(SPEC);
  vi.mocked(loadAuthOptionsFromEnv).mockReturnValue({
    consumerKey: 'ck',
    username: 'u',
    privateKey: 'pk',
  });
  vi.mocked(getAuthCredentials).mockResolvedValue({
    accessToken: 'token',
    instanceUrl: 'https://test.sf.com',
    tokenType: 'Bearer',
    expiresIn: 3600,
  });
  vi.mocked(fetchFixtures).mockImplementation(async (fixtures) => {
    const entries = Object.keys(fixtures);
    return Object.fromEntries(entries.map((name) => [name, '003XXX']));
  });
  vi.mocked(callApexRest).mockResolvedValue({
    statusCode: 200,
    body: JSON.stringify({ id: '003XXX' }),
    responseTime: 25,
  });
}

describe('fixtures.cache config schema', () => {
  it('defaults fixtures.cache to true and accepts explicit booleans', () => {
    const defaults = ConfigSchema.parse({ schemaVersion: 1 });
    expect(defaults.fixtures.cache).toBe(true);

    const disabled = ConfigSchema.parse({ schemaVersion: 1, fixtures: { cache: false } });
    expect(disabled.fixtures.cache).toBe(false);
  });
});

describe('fetchSoqlFixtures caching', () => {
  const tools = { emit: () => undefined, note: () => undefined };

  beforeEach(() => {
    vi.clearAllMocks();
    setupDefaults();
  });

  it('executes a single query when two cases share the same SOQL and cache is shared', async () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      org: { allowProduction: true },
      safety: { allowWriteMethods: true },
    });
    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);
    const fixtureCache = new Map<string, Promise<string>>();

    for (const item of items) {
      const outcome = await validateCommand(item.name, {
        config,
        resolved: item.resolved,
        fixtureCache,
      });
      expect(outcome.exitCode).toBe(ExitCode.SUCCESS);
    }

    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(callApexRest)).toHaveBeenCalledTimes(2);
  });

  it('shares an in-flight promise across concurrent cases', async () => {
    const config = ConfigSchema.parse({ schemaVersion: 1 });
    const fixtureCache = new Map<string, Promise<string>>();

    let resolveQuery!: (value: Record<string, string>) => void;
    vi.mocked(fetchFixtures).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveQuery = resolve;
        })
    );

    const p1 = fetchSoqlFixtures.run(
      {
        contract: { fixtures: { a: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } } },
        accessToken: 'token',
        instanceUrl: 'https://test.sf.com',
        apiVersion: '61.0',
        config,
        fixtureCache,
      },
      tools
    );
    const p2 = fetchSoqlFixtures.run(
      {
        contract: { fixtures: { b: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } } },
        accessToken: 'token',
        instanceUrl: 'https://test.sf.com',
        apiVersion: '61.0',
        config,
        fixtureCache,
      },
      tools
    );

    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledTimes(1);
    resolveQuery({ a: '003CONCURRENT' });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.fixtures).toEqual({ a: '003CONCURRENT' });
    expect(r2.fixtures).toEqual({ b: '003CONCURRENT' });
  });

  it('runs separate queries when SOQL, field, apiVersion, or instanceUrl differ', async () => {
    const config = ConfigSchema.parse({ schemaVersion: 1 });
    const fixtureCache = new Map<string, Promise<string>>();

    vi.mocked(fetchFixtures)
      .mockResolvedValueOnce({ id: '003A' })
      .mockResolvedValueOnce({ id: '001B' })
      .mockResolvedValueOnce({ name: 'NameC' })
      .mockResolvedValueOnce({ id: '003D' })
      .mockResolvedValueOnce({ id: '003E' });

    const base = {
      accessToken: 'token',
      instanceUrl: 'https://test.sf.com',
      apiVersion: '61.0',
      config,
      fixtureCache,
    };

    const r1 = await fetchSoqlFixtures.run(
      {
        ...base,
        contract: { fixtures: { id: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } } },
      },
      tools
    );
    const r2 = await fetchSoqlFixtures.run(
      {
        ...base,
        contract: { fixtures: { id: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' } } },
      },
      tools
    );
    const r3 = await fetchSoqlFixtures.run(
      {
        ...base,
        contract: { fixtures: { name: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Name' } } },
      },
      tools
    );
    const r4 = await fetchSoqlFixtures.run(
      {
        ...base,
        apiVersion: '62.0',
        contract: { fixtures: { id: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } } },
      },
      tools
    );
    const r5 = await fetchSoqlFixtures.run(
      {
        ...base,
        instanceUrl: 'https://other.sf.com',
        contract: { fixtures: { id: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } } },
      },
      tools
    );

    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledTimes(5);
    expect(r1.fixtures).toEqual({ id: '003A' });
    expect(r2.fixtures).toEqual({ id: '001B' });
    expect(r3.fixtures).toEqual({ name: 'NameC' });
    expect(r4.fixtures).toEqual({ id: '003D' });
    expect(r5.fixtures).toEqual({ id: '003E' });
  });

  it('does not cache failures and preserves onEmpty behavior', async () => {
    const configError = ConfigSchema.parse({ schemaVersion: 1 });
    const configSkip = ConfigSchema.parse({ schemaVersion: 1, fixtures: { onEmpty: 'skip' } });
    const fixtureCache = new Map<string, Promise<string>>();

    const soql = 'SELECT Id FROM Contact LIMIT 1';
    const input = {
      contract: { fixtures: { contactId: { soql, field: 'Id' } } },
      accessToken: 'token',
      instanceUrl: 'https://test.sf.com',
      apiVersion: '61.0',
      fixtureCache,
    };

    vi.mocked(fetchFixtures)
      .mockRejectedValueOnce(new NoTestDataError('contactId', soql))
      .mockRejectedValueOnce(new NoTestDataError('contactId', soql))
      .mockResolvedValueOnce({ contactId: '003RECOVERED' });

    await expect(fetchSoqlFixtures.run({ ...input, config: configError }, tools)).rejects.toThrow(
      NoTestDataError
    );

    await expect(fetchSoqlFixtures.run({ ...input, config: configSkip }, tools)).rejects.toThrow(
      SkipPipelineError
    );

    const recovered = await fetchSoqlFixtures.run({ ...input, config: configError }, tools);
    expect(recovered.fixtures).toEqual({ contactId: '003RECOVERED' });
    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledTimes(3);
  });

  it('disables caching when fixtures.cache is false', async () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      org: { allowProduction: true },
      safety: { allowWriteMethods: true },
      fixtures: { cache: false },
    });
    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);
    const fixtureCache = new Map<string, Promise<string>>();

    for (const item of items) {
      const outcome = await validateCommand(item.name, {
        config,
        resolved: item.resolved,
        fixtureCache,
      });
      expect(outcome.exitCode).toBe(ExitCode.SUCCESS);
    }

    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledTimes(2);
    expect(fixtureCache.size).toBe(0);
  });

  it('does not share cached fixtures across separate runs', async () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      org: { allowProduction: true },
      safety: { allowWriteMethods: true },
    });

    await validateCommand('contacts.contract.yaml', {
      config,
      fixtureCache: new Map(),
    });
    await validateCommand('contacts.contract.yaml', {
      config,
      fixtureCache: new Map(),
    });

    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledTimes(2);
  });
});
