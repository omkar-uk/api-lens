/**
 * test/resolved-contract.test.ts
 *
 * Covers the alternative contract source (`ResolvedContract`) and its
 * `provideContract` step. Contract files must keep producing exactly the same
 * pipeline events as before.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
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

import { validateCommand as runValidateCommand } from '../src/commands/validate.js';
import { ConfigSchema } from '../src/config/schema.js';
import { loadYaml } from '../src/config/yaml-loader.js';
import { loadOpenAPISpec } from '../src/spec/loader.js';
import { getAuthCredentials, loadAuthOptionsFromEnv } from '../src/auth/jwt.js';
import { fetchFixtures, callApexRest } from '../src/salesforce/client.js';
import { parseContract, provideContract } from '../src/pipeline/steps/contract.js';
import { ContractSchema, type Contract } from '../src/contract/schema.js';
import type { ResolvedContract } from '../src/contracts/types.js';
import type { RunOutcome, ValidationEvent } from '../src/validation/events.js';
import type { ValidationPresenter } from '../src/validation/presenter.js';

const TEST_CONFIG = ConfigSchema.parse({
  schemaVersion: 1,
  org: { allowProduction: true },
  safety: { allowWriteMethods: true },
});

const DEFAULT_CONFIG = ConfigSchema.parse({ schemaVersion: 1 });

const RAW_CONTRACT = {
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'GET',
  fixtures: {},
};

const SPEC: OpenAPI.Document = {
  openapi: '3.0.3',
  info: { title: 'Test', version: '1.0.0' },
  paths: {
    '/services/apexrest/contacts': {
      get: {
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

function makeTools() {
  return { emit: vi.fn(), note: vi.fn() };
}

function parsedContract(): Contract {
  return ContractSchema.parse(RAW_CONTRACT);
}

function makeResolved(overrides: Partial<ResolvedContract> = {}): ResolvedContract {
  return {
    id: 'contract.yaml',
    origin: { kind: 'files', detail: 'contract.yaml' },
    contract: parsedContract(),
    specPath: '/abs/contacts.v1.api.yaml',
    tags: [],
    warnings: [],
    ...overrides,
  };
}

function makePresenter() {
  const events: ValidationEvent[] = [];
  let outcome: RunOutcome | undefined;
  const presenter: ValidationPresenter = {
    start: () => undefined,
    emit: (event) => {
      events.push(event);
    },
    note: vi.fn(),
    diagnostic: vi.fn(),
    finish: (result) => {
      outcome = result;
    },
    dispose: () => undefined,
  };
  return { presenter, events, outcome: () => outcome };
}

/** Drops elapsed time so two runs can be compared event by event. */
function withoutDurations(events: ValidationEvent[]): ValidationEvent[] {
  return events.map((event) => {
    if (!('duration' in event)) return event;
    const copy: Record<string, unknown> = { ...event };
    delete copy['duration'];
    return copy as unknown as ValidationEvent;
  });
}

const validateCommand = (file: string, options: Parameters<typeof runValidateCommand>[1]) =>
  runValidateCommand(file, { ...options, config: TEST_CONFIG });

describe('provideContract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses an already resolved contract without reading a file', async () => {
    const resolved = makeResolved();
    const result = await provideContract.run(
      { contractFile: 'contract.yaml', config: TEST_CONFIG, resolved },
      makeTools()
    );

    expect(result).toEqual({ contract: resolved.contract, specPath: resolved.specPath });
    expect(loadYaml).not.toHaveBeenCalled();
  });

  it('falls back to loading the contract file when nothing is resolved', async () => {
    vi.mocked(loadYaml).mockResolvedValue(RAW_CONTRACT);
    const result = await provideContract.run(
      { contractFile: 'contract.yaml', config: TEST_CONFIG },
      makeTools()
    );

    expect(result).toEqual({ rawContract: RAW_CONTRACT });
    expect(loadYaml).toHaveBeenCalledWith('contract.yaml');
  });
});

describe('parseContract with a resolved contract', () => {
  it('accepts a contract that was already parsed by the shared schema', async () => {
    const contract = parsedContract();
    const result = await parseContract.run(
      { contractFile: 'contract.yaml', contract, config: TEST_CONFIG },
      makeTools()
    );

    expect(result.contract).toBe(contract);
  });

  it('still enforces the write-method gate', () => {
    const contract = ContractSchema.parse({ ...RAW_CONTRACT, method: 'POST' });
    expect(() =>
      parseContract.run(
        { contractFile: 'contract.yaml', contract, config: DEFAULT_CONFIG },
        makeTools()
      )
    ).toThrow(/Write method POST is disabled/);
  });

  it('still requires LIMIT in fixture SOQL', () => {
    const contract = ContractSchema.parse({
      ...RAW_CONTRACT,
      fixtures: { contactId: { soql: 'SELECT Id FROM Contact', field: 'Id' } },
    });
    expect(() =>
      parseContract.run(
        { contractFile: 'contract.yaml', contract, config: DEFAULT_CONFIG },
        makeTools()
      )
    ).toThrow(/must include a LIMIT clause/);
  });
});

describe('resolved contracts in the validate pipeline', () => {
  let originalExitCode: typeof process.exitCode;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalExitCode = process.exitCode;
    originalEnv = { ...process.env };
    process.exitCode = undefined;
    process.env['SF_API_VERSION'] = '61.0';
    vi.clearAllMocks();

    vi.mocked(loadYaml).mockResolvedValue(RAW_CONTRACT);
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
    vi.mocked(fetchFixtures).mockResolvedValue({});
    vi.mocked(callApexRest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ id: '003XXX' }),
      responseTime: 50,
    });
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    process.env = originalEnv;
  });

  it('emits the same presenter events as a contract file run', async () => {
    const fromFile = makePresenter();
    await validateCommand('contract.yaml', { presenter: fromFile.presenter });
    const fileEvents = withoutDurations(fromFile.events);

    vi.mocked(loadYaml).mockClear();

    const fromResolved = makePresenter();
    await validateCommand('contract.yaml', {
      presenter: fromResolved.presenter,
      resolved: makeResolved(),
    });

    expect(loadYaml).not.toHaveBeenCalled();
    expect(withoutDurations(fromResolved.events)).toEqual(fileEvents);
    expect(
      fromResolved.events
        .filter((event) => event.type === 'phase:start')
        .map((event) => (event.type === 'phase:start' ? event.phase : ''))
    ).toEqual([
      'contract',
      'contract-validation',
      'spec',
      'route',
      'authentication',
      'fixtures',
      'prepare-metrics',
      'variables',
      'request',
      'collect-metrics',
      'response-validation',
      'report',
    ]);
    const outcome = fromResolved.outcome();
    expect(outcome?.kind).toBe('report');
    if (outcome?.kind === 'report') expect(outcome.exitCode).toBe(0);
  });
});
