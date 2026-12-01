/**
 * test/validate-command.test.ts
 *
 * Integration-style tests for the validateCommand() orchestration.
 *
 * All external I/O is mocked:
 * - File system: vi.mock for loadYaml and loadOpenAPISpec
 * - Salesforce auth: vi.mock for getAuthCredentials / loadAuthOptionsFromEnv
 * - Salesforce client: vi.mock for fetchFixtures and callApexRest
 * - console.error / process.exitCode: spied on
 *
 * These tests verify that the command correctly orchestrates the pipeline
 * and sets the appropriate exit code for each scenario.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks (must be hoisted before imports that use them)
// ---------------------------------------------------------------------------

vi.mock('../src/config/yaml-loader.js', () => ({
  loadYaml: vi.fn(),
}));

vi.mock('../src/spec/loader.js', () => ({
  loadOpenAPISpec: vi.fn(),
}));

vi.mock('../src/auth/jwt.js', () => ({
  loadAuthOptionsFromEnv: vi.fn(),
  getAuthCredentials: vi.fn(),
}));

vi.mock('../src/salesforce/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/salesforce/client.js')>();
  return {
    ...actual,
    fetchFixtures: vi.fn(),
    callApexRest: vi.fn(),
  };
});

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { validateCommand as runValidateCommand } from '../src/commands/validate.js';
import { ConfigSchema } from '../src/config/schema.js';
import { loadYaml } from '../src/config/yaml-loader.js';
import { loadOpenAPISpec } from '../src/spec/loader.js';
import { loadAuthOptionsFromEnv, getAuthCredentials } from '../src/auth/jwt.js';
import { fetchFixtures, callApexRest, NoTestDataError } from '../src/salesforce/client.js';
import { ExitCode } from '../src/constants.js';
import type { OpenAPI } from 'openapi-types';

const TEST_CONFIG = ConfigSchema.parse({
  schemaVersion: 1,
  org: { allowProduction: true },
  safety: { allowWriteMethods: true },
});
const validateCommand = (file: string, options: Parameters<typeof runValidateCommand>[1]) =>
  runValidateCommand(file, { ...options, config: TEST_CONFIG });

// ---------------------------------------------------------------------------
// Test spec fixture
// ---------------------------------------------------------------------------

const MOCK_SPEC: OpenAPI.Document = {
  openapi: '3.0.3',
  info: { title: 'Test', version: '1.0.0' },
  paths: {
    '/services/apexrest/contacts': {
      get: {
        operationId: 'getContacts',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: {
                    id: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        operationId: 'postContact',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: {
                    id: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as unknown as OpenAPI.Document;

// ---------------------------------------------------------------------------
// Test contracts
// ---------------------------------------------------------------------------

const GET_CONTRACT = {
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'GET',
  fixtures: {},
};

const POST_CONTRACT = {
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
  fixtures: {
    contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' },
  },
  body: {
    id: '{contactId}',
    firstName: 'Arvind',
  },
};

// ---------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------

const AUTH_OPTS = { consumerKey: 'ck', username: 'u', privateKey: 'pk' };
const CREDENTIALS = {
  accessToken: 'token-abc',
  instanceUrl: 'https://test.sf.com',
  tokenType: 'Bearer',
  expiresIn: 3600,
};

function setupDefaults() {
  vi.mocked(loadYaml).mockResolvedValue(GET_CONTRACT);
  vi.mocked(loadOpenAPISpec).mockResolvedValue(MOCK_SPEC);
  vi.mocked(loadAuthOptionsFromEnv).mockReturnValue(AUTH_OPTS);
  vi.mocked(getAuthCredentials).mockResolvedValue(CREDENTIALS);
  vi.mocked(fetchFixtures).mockResolvedValue({});
  vi.mocked(callApexRest).mockResolvedValue({
    statusCode: 200,
    body: JSON.stringify({ id: '003XXX' }),
    responseTime: 123,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('validateCommand', () => {
  let originalExitCode: typeof process.exitCode;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalExitCode = process.exitCode;
    originalEnv = { ...process.env };
    process.exitCode = undefined;
    process.env['SF_API_VERSION'] = '61.0';
    vi.clearAllMocks();
    setupDefaults();
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    process.env = originalEnv;
  });

  // ── Happy paths ────────────────────────────────────────────────────────────

  it('sets exit code 0 for a successful GET request', async () => {
    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBeUndefined(); // 0 is the default
  });

  it('sets exit code 0 for a successful POST request with a JSON body', async () => {
    vi.mocked(loadYaml).mockResolvedValue(POST_CONTRACT);
    vi.mocked(fetchFixtures).mockResolvedValue({ contactId: '003XXX' });
    vi.mocked(callApexRest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ id: '003XXX' }),
      responseTime: 50,
    });

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBeUndefined();
  });

  it('passes fixture-substituted body to callApexRest', async () => {
    vi.mocked(loadYaml).mockResolvedValue(POST_CONTRACT);
    vi.mocked(fetchFixtures).mockResolvedValue({ contactId: '003REAL' });
    vi.mocked(callApexRest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ id: '003REAL' }),
      responseTime: 50,
    });

    await validateCommand('contract.yaml', {});

    expect(vi.mocked(callApexRest)).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ id: '003REAL' }),
      }),
      expect.any(Function)
    );
  });

  // ── Contract failure (exit code 1) ─────────────────────────────────────────

  it('sets exit code 1 when response does not match schema', async () => {
    vi.mocked(callApexRest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ name: 'missing-id' }), // id is required but missing
      responseTime: 100,
    });

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.CONTRACT_FAILURE);
  });

  // ── Tool errors (exit code 2) ──────────────────────────────────────────────

  it('sets exit code 2 when contract YAML is invalid', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadYaml).mockResolvedValue({ spec: 123 }); // invalid: spec must be string

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('sets exit code 2 when loadYaml throws (file not found)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadYaml).mockRejectedValue(new Error('ENOENT: no such file'));

    await validateCommand('nonexistent.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('sets exit code 2 when OpenAPI spec cannot be loaded', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadOpenAPISpec).mockRejectedValue(new Error('File not found'));

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('sets exit code 2 when endpoint is not in spec', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadYaml).mockResolvedValue({
      ...GET_CONTRACT,
      endpoint: '/not/in/spec',
    });

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('sets exit code 2 when authentication fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(getAuthCredentials).mockRejectedValue(new Error('Auth failed'));

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('defaults SF_API_VERSION to 61.0 when the environment override is missing', async () => {
    delete process.env['SF_API_VERSION'];

    await validateCommand('contract.yaml', {});
    expect(vi.mocked(fetchFixtures)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ apiVersion: '61.0' }),
      expect.any(Function),
      expect.any(Function)
    );
  });

  it('sets exit code 2 when SOQL returns no records (NoTestDataError)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadYaml).mockResolvedValue(POST_CONTRACT);
    vi.mocked(fetchFixtures).mockRejectedValue(
      new NoTestDataError('contactId', 'SELECT Id FROM Contact LIMIT 1')
    );

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('sets exit code 2 when the network request fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(callApexRest).mockRejectedValue(new Error('Network error'));

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  it('sets exit code 2 when body fixture substitution fails (missing fixture)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // POST contract expects contactId fixture, but we return an empty fixtures map
    vi.mocked(loadYaml).mockResolvedValue(POST_CONTRACT);
    vi.mocked(fetchFixtures).mockResolvedValue({}); // No contactId

    await validateCommand('contract.yaml', {});
    expect(process.exitCode).toBe(ExitCode.TOOL_ERROR);
    errorSpy.mockRestore();
  });

  // ── JSON output mode ───────────────────────────────────────────────────────

  it('outputs JSON report when --json flag is set', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await validateCommand('contract.yaml', { json: true });

    const allOutput = logSpy.mock.calls.flat().join('\n');
    const parsed = JSON.parse(allOutput) as { isValid: boolean };
    expect(parsed.isValid).toBe(true);
    logSpy.mockRestore();
  });

  // ── Verbose output mode ────────────────────────────────────────────────────

  it('prints response body when --verbose flag is set', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await validateCommand('contract.yaml', { verbose: true });

    const allOutput = logSpy.mock.calls.flat().join('\n');
    expect(allOutput).toContain('Response body:');
    expect(allOutput).toContain('"id": "003XXX"');
    logSpy.mockRestore();
  });
});
