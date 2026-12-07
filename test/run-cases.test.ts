/**
 * test/run-cases.test.ts
 *
 * Covers Task 04: one work item per expanded case, skipped cases, per-case
 * reporting, and `--case` / `--tag` filtering.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
import { buildContractWorkItems, filterContractWorkItems } from '../src/contract/work-items.js';
import { summarizeOutcomes } from '../src/validation/outcome-summary.js';
import { ConfigSchema } from '../src/config/schema.js';
import { loadYaml } from '../src/config/yaml-loader.js';
import { loadOpenAPISpec } from '../src/spec/loader.js';
import { getAuthCredentials, loadAuthOptionsFromEnv } from '../src/auth/jwt.js';
import { callApexRest, fetchFixtures } from '../src/salesforce/client.js';
import { renderJUnit } from '../src/report/junit.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { ExitCode } from '../src/constants.js';
import type { RunOutcome } from '../src/validation/events.js';

const TEST_CONFIG = ConfigSchema.parse({
  schemaVersion: 1,
  org: { allowProduction: true },
  safety: { allowWriteMethods: true },
});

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

const CASES_CONTRACT = {
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
  fixtures: {},
  body: { id: '003XXX', firstName: 'Arvind' },
  cases: [
    { name: 'pass', tags: ['smoke'] },
    { name: 'status mismatch', tags: ['negative'], expectedStatus: 201 },
    { name: 'schema failure', tags: ['negative'] },
    { name: 'skipped case', tags: ['wip'], skip: 'pending Apex fix' },
  ],
};

const validateCommand = (file: string, options: Parameters<typeof runValidateCommand>[1]) =>
  runValidateCommand(file, { ...options, config: TEST_CONFIG });

function setupDefaults() {
  vi.mocked(loadYaml).mockResolvedValue(CASES_CONTRACT);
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
}

describe('buildContractWorkItems', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDefaults();
  });

  it('creates one work item per case with named ids and metadata', async () => {
    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);

    expect(items.map((item) => item.name)).toEqual([
      '/abs/contacts.contract.yaml > pass',
      '/abs/contacts.contract.yaml > status mismatch',
      '/abs/contacts.contract.yaml > schema failure',
      '/abs/contacts.contract.yaml > skipped case',
    ]);
    expect(items.every((item) => item.resolved !== undefined)).toBe(true);
    expect(items[0]?.resolved?.caseName).toBe('pass');
    expect(items[0]?.resolved?.tags).toEqual(['smoke']);
    expect(items[3]?.resolved?.skipped).toBe('pending Apex fix');
    expect(items[1]?.resolved?.contract.expectedStatus).toBe(201);
    expect('cases' in (items[0]?.resolved?.contract ?? {})).toBe(false);
  });

  it('keeps the plain file id for a contract without cases', async () => {
    vi.mocked(loadYaml).mockResolvedValue({
      spec: 'contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'GET',
      fixtures: {},
    });

    const items = await buildContractWorkItems(['/abs/plain.contract.yaml']);
    expect(items).toHaveLength(1);
    expect(items[0]?.name).toBe('/abs/plain.contract.yaml');
    expect(items[0]?.resolved?.caseName).toBeUndefined();
  });

  it('keeps an explicit case named "default" distinct from the implicit default', async () => {
    vi.mocked(loadYaml).mockResolvedValue({
      spec: 'contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'GET',
      fixtures: {},
      cases: [{ name: 'default' }],
    });

    const items = await buildContractWorkItems(['/abs/named-default.contract.yaml']);
    expect(items).toHaveLength(1);
    expect(items[0]?.name).toBe('/abs/named-default.contract.yaml > default');
    expect(items[0]?.resolved?.caseName).toBe('default');
  });

  it('reports an expansion error for that file only', async () => {
    vi.mocked(loadYaml).mockResolvedValue({
      spec: 'contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'POST',
      fixtures: {},
      table: { columns: ['name', 'email'], rows: [['only-one-cell']] },
    });

    const items = await buildContractWorkItems(['/abs/bad.contract.yaml']);
    expect(items).toHaveLength(1);
    expect(items[0]?.error).toContain('Error expanding contract cases');
    expect(items[0]?.resolved).toBeUndefined();
  });
});

describe('filterContractWorkItems', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDefaults();
  });

  it('filters by case and tag case-insensitively', async () => {
    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);

    const byCase = filterContractWorkItems(items, { cases: ['PASS'], tags: [] });
    expect(byCase.items.map((item) => item.resolved?.caseName)).toEqual(['pass']);
    expect(byCase.matchedCases).toBe(1);

    const byTag = filterContractWorkItems(items, { cases: [], tags: ['NEGATIVE'] });
    expect(byTag.items.map((item) => item.resolved?.caseName)).toEqual([
      'status mismatch',
      'schema failure',
    ]);

    const combined = filterContractWorkItems(items, {
      cases: ['status mismatch'],
      tags: ['negative'],
    });
    expect(combined.items.map((item) => item.resolved?.caseName)).toEqual(['status mismatch']);
  });

  it('returns no matches and lists available names when a filter misses', async () => {
    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);

    const result = filterContractWorkItems(items, { cases: ['does not exist'], tags: [] });
    expect(result.matchedCases).toBe(0);
    expect(result.availableCases).toEqual([
      'pass',
      'status mismatch',
      'schema failure',
      'skipped case',
    ]);
  });
});

describe('running every case', () => {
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

  it('runs pass, status mismatch and schema failure, and skips without calling Salesforce', async () => {
    vi.mocked(callApexRest)
      .mockResolvedValueOnce({
        statusCode: 200,
        body: JSON.stringify({ id: '003XXX' }),
        responseTime: 10,
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        body: JSON.stringify({ id: '003XXX' }),
        responseTime: 11,
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        body: JSON.stringify({ name: 'missing-id' }),
        responseTime: 12,
      });

    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);
    const outcomes: {
      name: string;
      outcome: RunOutcome;
      contract?: string;
      case?: string;
    }[] = [];

    for (const item of items) {
      const outcome = await validateCommand(item.name, {
        ...(item.resolved ? { resolved: item.resolved } : {}),
      });
      outcomes.push({
        name: item.name,
        outcome,
        ...(item.resolved?.caseName !== undefined
          ? {
              contract: item.resolved.origin.detail,
              case: item.resolved.caseName,
            }
          : {}),
      });
    }

    expect(outcomes.map(({ outcome }) => outcome.exitCode)).toEqual([0, 1, 1, 0]);
    expect(outcomes[3]?.outcome.kind).toBe('skipped');
    expect(callApexRest).toHaveBeenCalledTimes(3);
    expect(process.exitCode).toBe(ExitCode.CONTRACT_FAILURE);

    const summary = summarizeOutcomes(outcomes);
    expect(summary).toEqual({ total: 4, passed: 1, failed: 2, errors: 0, skipped: 1 });

    for (const { outcome, case: caseName } of outcomes) {
      if (outcome.kind !== 'report') continue;
      expect(outcome.report.contract).toBe('/abs/contacts.contract.yaml');
      expect(outcome.report.case).toBe(caseName);
    }

    const junit = renderJUnit(outcomes);
    expect(junit).toContain('name="pass" classname="/abs/contacts.contract.yaml"');
    expect(junit).toContain('name="status mismatch" classname="/abs/contacts.contract.yaml"');
    expect(junit).toContain('name="skipped case" classname="/abs/contacts.contract.yaml"');
    expect(junit).toContain('<skipped message="pending Apex fix"/>');

    const markdown = renderMarkdown(outcomes, {
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      version: '0.1.0',
    });
    expect(markdown).toContain('/abs/contacts.contract.yaml &gt; pass');
    expect(markdown).toContain('/abs/contacts.contract.yaml &gt; skipped case');
  });

  it('runs only the filtered case', async () => {
    vi.mocked(callApexRest).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ id: '003XXX' }),
      responseTime: 10,
    });

    const items = await buildContractWorkItems(['/abs/contacts.contract.yaml']);
    const filtered = filterContractWorkItems(items, { cases: ['pass'], tags: [] });

    const outcome = await validateCommand(filtered.items[0]!.name, {
      ...(filtered.items[0]!.resolved ? { resolved: filtered.items[0]!.resolved } : {}),
    });

    expect(outcome.exitCode).toBe(0);
    expect(callApexRest).toHaveBeenCalledTimes(1);
    expect(outcome.kind === 'report' ? outcome.report.case : undefined).toBe('pass');
  });

  it('turns a precomputed expansion failure into a tool error without Salesforce calls', async () => {
    const outcome = await validateCommand('/abs/bad.contract.yaml', {
      failure: {
        message: 'Error expanding contract cases: bad row',
        phase: 'contract-validation',
      },
    });

    expect(outcome).toEqual({
      kind: 'error',
      phase: 'contract-validation',
      message: 'Error expanding contract cases: bad row',
      exitCode: ExitCode.TOOL_ERROR,
    });
    expect(callApexRest).not.toHaveBeenCalled();
  });
});
