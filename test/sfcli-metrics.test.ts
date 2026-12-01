import { access, rm, stat } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';
import { chooseLog, parseLimitUsage, parseSoqlExecutions } from '../src/sfcli/metrics.js';
import {
  assertSfCliUsable,
  MINIMUM_SF_VERSION,
  createBridgeSfSession,
  resolveSessionPlan,
  type SfPreflight,
} from '../src/sfcli/session.js';
import { createSfRunner, SfCliError, type SfRunner } from '../src/sfcli/runner.js';
import { redactSecrets, sanitizeSoqlQuery } from '../src/report/sanitize.js';

describe('Salesforce CLI metrics support', () => {
  it('reports missing and unsupported Salesforce CLI versions during preflight', async () => {
    const config = ConfigSchema.parse({ schemaVersion: 1, metrics: { enabled: true } });
    const missing: SfRunner = {
      async run() {
        throw new SfCliError('missing', 'ENOENT');
      },
    };
    await expect(assertSfCliUsable(config, missing)).rejects.toThrow(
      /Salesforce CLI is not installed/
    );
    const verboseConfig = ConfigSchema.parse({
      schemaVersion: 1,
      output: { verbose: true },
    });
    await expect(assertSfCliUsable(verboseConfig, missing)).resolves.toBeUndefined();

    const old: SfRunner = {
      async run() {
        return { status: 0, result: '@salesforce/cli/2.136.7 linux-x64 node-v22.19.0' };
      },
    };
    await expect(assertSfCliUsable(config, old)).rejects.toThrow(
      new RegExp(`${MINIMUM_SF_VERSION.replaceAll('.', '\\.')} or newer`)
    );
  });

  it('parses governor usage across namespaces and ignores hostile or unknown lines', () => {
    const body = [
      'EXECUTION_STARTED',
      '13:10:14.231 (123456789)|LIMIT_USAGE_FOR_NS|(default)|',
      'Number of SOQL queries: 2 out of 100',
      'Number of query rows: 8 out of 50000',
      'Number of SOSL queries: 0 out of 20',
      'Number of DML statements: 1 out of 150',
      'Number of DML rows: 4 out of 10000',
      'Maximum CPU time: 120 out of 10000',
      'Maximum heap size: 1024 out of 6000000',
      'Number of callouts: 0 out of 100',
      '13:10:14.231 (123456789)|LIMIT_USAGE_FOR_NS|managed_pkg|',
      'Number of SOQL queries: 1 out of 100',
      'Maximum CPU time: 12 out of 10000',
      '13:10:14.231 (123456789)|CUMULATIVE_LIMIT_USAGE_END|',
      'USER_DEBUG|token=00D000000000000AAA!never-report-this',
      'USER_DEBUG|Number of SOQL queries: 999 out of 999',
      'Unknown hostile payload: <script>alert(1)</script>',
    ].join('\n');
    const parsed = parseLimitUsage(body);
    expect(parsed?.soqlQueries).toEqual({ used: 3, limit: 100, percent: 3 });
    expect(parsed?.cpuTimeMs).toEqual({ used: 132, limit: 10000, percent: 1.32 });
    expect(parsed?.heapBytes).toEqual({ used: 1024, limit: 6000000, percent: 0.02 });
    expect(JSON.stringify(parsed)).not.toContain('never-report-this');
    expect(parseLimitUsage('LIMIT_USAGE_FOR_NS|(default)|\nno known metrics')).toBeUndefined();
    expect(
      parseLimitUsage('LIMIT_USAGE_FOR_NS|(default)|\n'.padEnd(2_000_001, 'x'))
    ).toBeUndefined();
    expect(parseLimitUsage('Number of SOQL queries: 1 out of 100')).toBeUndefined();
  });

  it('parses endpoint SOQL begin/end events and uses server execution duration', () => {
    const executions = parseSoqlExecutions(
      [
        "13:10:14.231 (1000000)|SOQL_EXECUTE_BEGIN|[42]|Aggregations:0|SELECT Id FROM Contact WHERE Email = 'person@example.test'",
        '13:10:14.236 (6000000)|SOQL_EXECUTE_END|[42]|Rows:1|Duration: 5',
        '13:10:14.238 (8000000)|SOQL_EXECUTE_BEGIN|[51]|Aggregations:0|SELECT Id FROM Account',
        '13:10:14.241 (11000000)|SOQL_EXECUTE_END|[51]|Rows:2',
        '13:10:14.241 (11000000)|USER_DEBUG|fake |SOQL_EXECUTE_BEGIN|SELECT secret',
      ].join('\n')
    );
    expect(executions).toEqual([
      {
        source: 'endpoint',
        query: "SELECT Id FROM Contact WHERE Email = 'person@example.test'",
        timing: 'server',
        executionTimeMs: 5,
        rows: 1,
      },
      {
        source: 'endpoint',
        query: 'SELECT Id FROM Account',
        timing: 'server',
        executionTimeMs: 3,
        rows: 2,
      },
    ]);
  });

  it('parses Salesforce log timestamps with a single fractional digit', () => {
    const executions = parseSoqlExecutions(
      [
        '13:10:14.0 (1000000)|SOQL_EXECUTE_BEGIN|[42]|Aggregations:0|SELECT Id FROM Contact',
        '13:10:14.5 (6000000)|SOQL_EXECUTE_END|[42]|Rows:1',
      ].join('\n')
    );
    expect(executions).toEqual([
      {
        source: 'endpoint',
        query: 'SELECT Id FROM Contact',
        timing: 'server',
        executionTimeMs: 5,
        rows: 1,
      },
    ]);
  });

  it('sanitizes secret values from SOQL while preserving query structure', () => {
    expect(
      sanitizeSoqlQuery("SELECT Id FROM Contact WHERE Email = 'person@example.test'", ['Email'])
    ).toBe('SELECT Id FROM Contact WHERE Email = [redacted]');
    expect(sanitizeSoqlQuery("SELECT Id FROM Contact WHERE Name = 'A Name'", ['Email'])).toBe(
      "SELECT Id FROM Contact WHERE Name = 'A Name'"
    );
  });

  it('attributes one exact log, selects a unique nearest match, and rejects ties', () => {
    const request = {
      endpoint: '/services/apexrest/accounts/123',
      method: 'GET',
      responseTimeMs: 100,
      elapsedSincePrepareMs: 800,
    };
    const marker = 1_000_000;
    const exact = {
      Id: '07L000000000001AAA',
      StartTime: new Date(marker + 700).toISOString(),
      Operation: '/accounts/123',
      Request: 'Api',
    };
    expect(chooseLog([exact], marker, request)).toMatchObject({
      record: exact,
      attribution: 'exact',
    });
    const farther = {
      ...exact,
      Id: '07L000000000002AAA',
      StartTime: new Date(marker + 100).toISOString(),
    };
    expect(chooseLog([exact, farther], marker, request)).toMatchObject({
      record: exact,
      attribution: 'best-effort',
    });
    const tie = { ...exact, Id: '07L000000000003AAA' };
    expect(chooseLog([exact, tie], marker, request)).toMatchObject({ attribution: 'ambiguous' });
    expect(chooseLog([], marker, request)).toMatchObject({ attribution: 'ambiguous' });

    const collection = {
      Id: '07L000000000004AAA',
      StartTime: new Date(marker + 700).toISOString(),
      Operation: '/accounts',
      Request: 'Api',
    };
    expect(
      chooseLog([collection], marker, { ...request, endpoint: '/services/apexrest/accounts' })
    ).toMatchObject({ record: collection, attribution: 'exact' });

    const alternate = {
      ...exact,
      Id: '07L000000000005AAA',
      Operation: 'ApexRestRequest',
      Request: 'GET /services/apexrest/accounts/123',
    };
    expect(chooseLog([alternate], marker, request)).toMatchObject({
      record: alternate,
      attribution: 'best-effort',
    });
  });

  it('resolves all auth/session combinations without retaining secrets in a JWT plan', async () => {
    const bridgeConfig = ConfigSchema.parse({ schemaVersion: 1, metrics: { enabled: true } });
    const bridge = await resolveSessionPlan(bridgeConfig, unusedRunner);
    expect(bridge).toMatchObject({ auth: 'jwt', sfSession: 'bridge', targetOrg: null });
    expect(JSON.stringify(bridge)).not.toContain('accessToken');

    const targetConfig = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: true, sfCli: { session: 'target-org', targetOrg: 'qa' } },
    });
    const targetPreflight: SfPreflight = {
      version: '2.156.8',
      org: {
        username: 'api@example.test',
        orgId: '00D000000000001AAA',
        instanceUrl: 'https://example.my.salesforce.com',
      },
    };
    expect(await resolveSessionPlan(targetConfig, unusedRunner, targetPreflight)).toMatchObject({
      auth: 'jwt',
      sfSession: 'target-org',
      targetOrg: 'qa',
      sfOrg: targetPreflight.org,
    });

    const cliConfig = ConfigSchema.parse({
      schemaVersion: 1,
      org: { auth: 'sf-cli' },
      metrics: { enabled: true, sfCli: { targetOrg: 'qa' } },
    });
    const cliPreflight: SfPreflight = {
      version: '2.156.8',
      org: { ...targetPreflight.org!, accessToken: 'secret-token' },
    };
    expect(await resolveSessionPlan(cliConfig, unusedRunner, cliPreflight)).toMatchObject({
      auth: 'sf-cli',
      targetOrg: 'qa',
      org: { accessToken: 'secret-token' },
    });

    const cliWithoutMetrics = ConfigSchema.parse({
      schemaVersion: 1,
      org: { auth: 'sf-cli' },
      metrics: { enabled: false, sfCli: { targetOrg: 'qa' } },
    });
    expect(await resolveSessionPlan(cliWithoutMetrics, unusedRunner, cliPreflight)).toMatchObject({
      auth: 'sf-cli',
      targetOrg: 'qa',
      org: { accessToken: 'secret-token' },
    });

    const cliTargetOrgConfig = ConfigSchema.parse({
      schemaVersion: 1,
      org: { auth: 'sf-cli' },
      metrics: { sfCli: { session: 'target-org', targetOrg: 'qa' } },
    });
    expect(await resolveSessionPlan(cliTargetOrgConfig, unusedRunner, cliPreflight)).toMatchObject({
      auth: 'sf-cli',
      sfSession: 'target-org',
      targetOrg: 'qa',
    });
  });

  it('bridges a token only through the environment and removes the private directory', async () => {
    const calls: Array<{ args: string[]; env?: Record<string, string> }> = [];
    const runner: SfRunner = {
      async run(args, opts) {
        calls.push({ args, env: opts.env });
        return { status: 0 };
      },
    };
    const bridge = await createBridgeSfSession(
      runner,
      '00D000000000001AAA!secret-token',
      'https://example.my.salesforce.com',
      1000
    );
    const call = calls[0];
    expect(call).toBeDefined();
    expect(call?.args.join(' ')).not.toContain('secret-token');
    expect(call?.args).toContain('--instance-url');
    expect(call?.args).toContain('--no-prompt');
    expect(call?.args).toContain('--alias');
    expect(call?.args).toContain('--json');
    expect(call?.env?.['SFDX_ACCESS_TOKEN']).toBe('00D000000000001AAA!secret-token');
    expect(call?.env?.['SF_DATA_DIR']).toBeDefined();
    expect((await stat(call?.env?.['SF_DATA_DIR'] ?? '')).mode & 0o777).toBe(0o700);
    await bridge.cleanup();
    await expect(access(call?.env?.['SF_DATA_DIR'] ?? '')).rejects.toThrow();
  });

  it('redacts Salesforce auth URLs, session IDs, and token assignments', () => {
    const safe = redactSecrets(
      'force://refresh-token@example.test 00D000000000001AAA!session accessToken=token-value refresh_token=another-value'
    );
    expect(safe).not.toContain('refresh-token@example.test');
    expect(safe).not.toContain('00D000000000001AAA!session');
    expect(safe).not.toContain('token-value');
    expect(safe).not.toContain('another-value');
  });

  it('removes a temporary sf data directory when bridge login fails', async () => {
    let dataDir = '';
    const runner: SfRunner = {
      async run(_args, opts) {
        dataDir = opts.env?.['SF_DATA_DIR'] ?? '';
        throw new SfCliError('bad login');
      },
    };
    await expect(
      createBridgeSfSession(runner, 'secret-token', 'https://example.test', 1000)
    ).rejects.toThrow('bad login');
    await expect(access(dataDir)).rejects.toThrow();
  });

  it('removes the temporary sf data directory before re-raising SIGINT', async () => {
    let dataDir = '';
    const runner: SfRunner = {
      async run(_args, opts) {
        dataDir = opts.env?.['SF_DATA_DIR'] ?? '';
        return { status: 0 };
      },
    };
    const before = new Set(process.listeners('SIGINT'));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      await createBridgeSfSession(runner, 'temporary-token', 'https://example.test', 1000);
      const handler = process.listeners('SIGINT').find((listener) => !before.has(listener));
      expect(handler).toBeTypeOf('function');
      if (handler) Reflect.apply(handler, process, []);
      await vi.waitFor(async () => {
        await expect(access(dataDir)).rejects.toThrow();
        expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT');
      });
    } finally {
      kill.mockRestore();
      if (dataDir) await rm(dataDir, { force: true, recursive: true });
    }
  });

  it('parses only the CLI JSON envelope and redacts non-zero status errors', async () => {
    const runner = createSfRunner(process.execPath);
    const result = await runner.run(
      ['-e', `process.stdout.write(JSON.stringify({status:0,result:{value:4},stack:'ignored'}))`],
      { timeoutMs: 2000 }
    );
    expect(result).toEqual({ status: 0, result: { value: 4 } });

    await expect(
      runner.run(
        [
          '-e',
          `process.stdout.write(JSON.stringify({status:2,name:'AuthError',message:'accessToken: secret-token',exitCode:2}));process.exitCode=2`,
        ],
        { timeoutMs: 2000 }
      )
    ).rejects.toMatchObject({ name: 'SfCliError', message: 'accessToken: [redacted]' });
  });
});

const unusedRunner: SfRunner = {
  async run() {
    throw new Error('This fake runner should not be used.');
  },
};
