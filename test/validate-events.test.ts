import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { OpenAPI } from 'openapi-types';
import type { RunOutcome, ValidationEvent } from '../src/validation/events.js';
import type { ValidationPresenter } from '../src/validation/presenter.js';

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
import { ExitCode } from '../src/constants.js';

const TEST_CONFIG = ConfigSchema.parse({
  schemaVersion: 1,
  org: { allowProduction: true },
  safety: { allowWriteMethods: true },
});
const validateCommand = (file: string, options: Parameters<typeof runValidateCommand>[1]) =>
  runValidateCommand(file, { ...options, config: TEST_CONFIG });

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

const CONTRACT = {
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
  fixtures: { contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
  body: { id: '{contactId}' },
};

function makePresenter() {
  const events: ValidationEvent[] = [];
  let outcome: RunOutcome | undefined;
  let started = false;
  let disposed = false;
  const presenter: ValidationPresenter = {
    start: () => {
      started = true;
    },
    emit: (event) => {
      events.push(event);
    },
    note: vi.fn(),
    diagnostic: vi.fn(),
    finish: (result) => {
      outcome = result;
    },
    dispose: () => {
      disposed = true;
    },
  };
  return {
    presenter,
    events,
    outcome: () => outcome,
    started: () => started,
    disposed: () => disposed,
  };
}

describe('validation lifecycle events', () => {
  let originalExitCode: typeof process.exitCode;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalExitCode = process.exitCode;
    originalEnv = { ...process.env };
    process.exitCode = undefined;
    process.env['SF_API_VERSION'] = '61.0';
    vi.clearAllMocks();

    vi.mocked(loadYaml).mockResolvedValue(CONTRACT);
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
    vi.mocked(fetchFixtures).mockResolvedValue({ contactId: '003XXX' });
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

  it('emits ordered pipeline events and a report outcome', async () => {
    const recorder = makePresenter();
    await validateCommand('contract.yaml', { presenter: recorder.presenter });

    expect(recorder.started()).toBe(true);
    expect(recorder.disposed()).toBe(true);

    const startPhases = recorder.events
      .filter((event) => event.type === 'phase:start')
      .map((event) => (event.type === 'phase:start' ? event.phase : ''));
    expect(startPhases).toEqual([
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

    const types = recorder.events.map((event) => event.type);
    expect(types).toContain('contract:loaded');
    expect(types).toContain('request:complete');
    expect(types).toContain('validation:complete');

    const outcome = recorder.outcome();
    expect(outcome?.kind).toBe('report');
    if (outcome?.kind === 'report') {
      expect(outcome.exitCode).toBe(ExitCode.SUCCESS);
      expect(outcome.report.isValid).toBe(true);
    }
    expect(process.exitCode).toBeUndefined();
  });

  it('emits a failure event and sets exit code 2 when authentication fails', async () => {
    vi.mocked(getAuthCredentials).mockRejectedValue(new Error('bad jwt'));
    const recorder = makePresenter();
    await validateCommand('contract.yaml', { presenter: recorder.presenter });

    const failure = recorder.events.find(
      (event) => event.type === 'phase:failure' && event.phase === 'authentication'
    );
    expect(failure).toBeDefined();
    expect(recorder.outcome()).toMatchObject({
      kind: 'error',
      phase: 'authentication',
      exitCode: ExitCode.TOOL_ERROR,
    });
    expect(recorder.disposed()).toBe(true);
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
  });

  it('finishes the presenter even when the presentation layer throws', async () => {
    const recorder = makePresenter();
    recorder.presenter.emit = () => {
      throw new Error('render failed');
    };
    await validateCommand('contract.yaml', { presenter: recorder.presenter });
    expect(recorder.outcome()?.kind).toBe('report');
    expect(recorder.disposed()).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it('does not let a finish failure change a successful result', async () => {
    const recorder = makePresenter();
    recorder.presenter.finish = () => {
      throw new Error('terminal gone');
    };
    await validateCommand('contract.yaml', { presenter: recorder.presenter });
    expect(process.exitCode).toBeUndefined();
    expect(recorder.disposed()).toBe(true);
  });

  it('keeps JSON stdout machine-readable in verbose mode', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await validateCommand('contract.yaml', { json: true, verbose: true });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const output = String(logSpy.mock.calls[0]?.[0]);
    const parsed = JSON.parse(output) as { isValid: boolean };
    expect(parsed.isValid).toBe(true);

    const diagnostics = errorSpy.mock.calls.flat().join('\n');
    expect(diagnostics).toContain('Loading contract:');

    logSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
