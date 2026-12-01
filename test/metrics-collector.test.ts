import { describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';
import { SfMetricsCollector } from '../src/sfcli/metrics.js';
import type { SfRunner } from '../src/sfcli/runner.js';
import type { SessionPlan } from '../src/sfcli/session.js';

describe('SfMetricsCollector', () => {
  it('polls with backoff, parses metrics, and cleans up without reading org API limits', async () => {
    vi.useFakeTimers();
    const serverNow = new Date('2026-11-30T12:00:00.000Z');
    const logText = [
      'EXECUTION_STARTED',
      "13:10:14.231 (1000000)|SOQL_EXECUTE_BEGIN|[42]|Aggregations:0|SELECT Id FROM Contact WHERE Email = 'person@example.test'",
      '13:10:14.236 (6000000)|SOQL_EXECUTE_END|[42]|Rows:1|Duration: 5',
      'LIMIT_USAGE_FOR_NS|(default)|',
      'Number of SOQL queries: 3 out of 100',
      'Number of query rows: 12 out of 50000',
      'Number of DML statements: 1 out of 150',
      'Maximum CPU time: 145 out of 10000',
      'Maximum heap size: 2048 out of 6000000',
      'Number of callouts: 0 out of 100',
      'USER_DEBUG|accessToken=00D000000000001AAA!must-not-be-in-the-report',
    ].join('\n');
    const logId = '07L000000000001AAA';
    let logQueries = 0;
    const calls: string[][] = [];
    const sf: SfRunner = {
      async run(args) {
        calls.push(args);
        if (args[1] === 'query') {
          const soql = args[args.indexOf('--query') + 1] ?? '';
          if (soql.includes('FROM DebugLevel')) return { status: 0, result: { records: [] } };
          if (soql.includes('FROM TraceFlag'))
            return {
              status: 0,
              result: {
                records: [
                  {
                    Id: '07L000000000099AAA',
                    DebugLevelId: '7dl000000000099AAA',
                    StartDate: '2026-11-30T11:00:00.000Z',
                    ExpirationDate: '2099-01-01T00:00:00.000Z',
                    LogType: 'USER_DEBUG',
                  },
                ],
              },
            };
          if (soql.includes('FROM ApexLog')) {
            logQueries += 1;
            if (logQueries === 1) return { status: 0, result: { records: [] } };
            return {
              status: 0,
              result: {
                records: [
                  {
                    Id: logId,
                    StartTime: serverNow.toISOString(),
                    Operation: '/accounts/123',
                    Request: 'Api',
                    DurationMilliseconds: 158,
                    LogLength: logText.length,
                    Status: 'Success',
                  },
                ],
              },
            };
          }
        }
        if (args[1] === 'create') {
          return {
            status: 0,
            result: {
              id: args.includes('DebugLevel') ? '7dl000000000001AAA' : '07L000000000002AAA',
            },
          };
        }
        if (args[0] === 'apex') return { status: 0, result: [{ log: logText }] };
        return { status: 0, result: { id: 'deleted' } };
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response('{}', {
          status: 200,
          headers: { date: serverNow.toUTCString() },
        })
    ) as typeof fetch;
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: true, soqlDetails: true, waitMs: 500 },
      output: { verbose: true },
      safety: { redact: ['Email'] },
    });
    const collector = new SfMetricsCollector(sf, config);
    const sessionPlan: SessionPlan = {
      auth: 'sf-cli',
      sfSession: 'bridge',
      targetOrg: 'qa',
      allowUserMismatch: false,
      org: {
        accessToken: '00D000000000001AAA!only-in-memory',
        instanceUrl: 'https://tested.my.salesforce.com',
        username: 'api@example.test',
        orgId: '00D000000000001AAA',
      },
    };
    try {
      const context = await collector.prepare({
        config,
        sessionPlan,
        accessToken: '00D000000000001AAA!only-in-memory',
        instanceUrl: 'https://tested.my.salesforce.com',
        userId: '005000000000001AAA',
        fixtureQueries: [
          {
            source: 'fixture',
            label: 'contactId',
            query: 'SELECT Id FROM Contact WHERE Email = [redacted]',
            executionTimeMs: 20.5,
            timing: 'client-round-trip',
            rows: 1,
          },
        ],
      });
      expect(context.status).toBe('ready');
      expect(context.serverMarkerMs).toBe(serverNow.getTime());
      const resultPromise = collector.collect(context, {
        endpoint: '/services/apexrest/accounts/123',
        method: 'GET',
        responseTimeMs: 100,
        elapsedSincePrepareMs: 800,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(logQueries).toBe(1);
      await vi.advanceTimersByTimeAsync(100);
      const result = await resultPromise;
      expect(result).toMatchObject({
        status: 'collected',
        attribution: 'exact',
        serverDurationMs: 158,
        limits: {
          cpuTimeMs: { used: 145, limit: 10000, percent: 1.45 },
          soqlQueries: { used: 3, limit: 100, percent: 3 },
          queryRows: { used: 12, limit: 50000, percent: 0.02 },
          dmlStatements: { used: 1, limit: 150, percent: 0.67 },
          heapBytes: { used: 2048, limit: 6000000, percent: 0.03 },
          callouts: { used: 0, limit: 100, percent: 0 },
        },
        soqlExecutions: [
          {
            source: 'fixture',
            label: 'contactId',
            query: 'SELECT Id FROM Contact WHERE Email = [redacted]',
            executionTimeMs: 20.5,
            timing: 'client-round-trip',
            rows: 1,
          },
          {
            source: 'endpoint',
            query: 'SELECT Id FROM Contact WHERE Email = [redacted]',
            executionTimeMs: 5,
            timing: 'server',
            rows: 1,
          },
        ],
        logId,
      });
      expect(JSON.stringify(result)).not.toContain('must-not-be-in-the-report');
      await collector.cleanup(context);
      expect(calls.some((args) => args.includes('TraceFlag'))).toBe(true);
      expect(calls.some((args) => args.includes('DebugLevel'))).toBe(true);
      expect(calls.some((args) => args[1] === 'update' && args.includes('TraceFlag'))).toBe(false);
      expect(
        calls.some(
          (args) =>
            args[1] === 'delete' &&
            args.includes('TraceFlag') &&
            args.includes('07L000000000099AAA')
        )
      ).toBe(false);
      const debugLevelCreate = calls.find(
        (args) => args[1] === 'create' && args.includes('DebugLevel')
      );
      expect(debugLevelCreate?.join(' ')).toContain('Database=INFO');
    } finally {
      globalThis.fetch = originalFetch;
      vi.useRealTimers();
    }
  });

  it('collects verbose endpoint SOQL details even when governor metrics are disabled', async () => {
    const serverNow = new Date('2026-11-30T12:00:00.000Z');
    const logText = [
      "13:10:14.231 (1000000)|SOQL_EXECUTE_BEGIN|[42]|Aggregations:0|SELECT Id FROM Contact WHERE Email = 'person@example.test'",
      '13:10:14.236 (6000000)|SOQL_EXECUTE_END|[42]|Rows:1|Duration: 5',
    ].join('\n');
    const calls: string[][] = [];
    const sf: SfRunner = {
      async run(args) {
        calls.push(args);
        if (args[1] === 'query') {
          const soql = args[args.indexOf('--query') + 1] ?? '';
          if (soql.includes('FROM DebugLevel') || soql.includes('FROM TraceFlag'))
            return { status: 0, result: { records: [] } };
          if (soql.includes('FROM ApexLog'))
            return {
              status: 0,
              result: {
                records: [
                  {
                    Id: '07L000000000001AAA',
                    StartTime: serverNow.toISOString(),
                    Operation: '/contacts/123',
                    Request: 'Api',
                    DurationMilliseconds: 160,
                    LogLength: logText.length,
                    Status: 'Success',
                  },
                ],
              },
            };
        }
        if (args[1] === 'create')
          return {
            status: 0,
            result: {
              id: args.includes('DebugLevel') ? '7dl000000000001AAA' : '07L000000000002AAA',
            },
          };
        if (args[0] === 'apex') return { status: 0, result: [{ log: logText }] };
        return { status: 0, result: { id: 'deleted' } };
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response('{}', {
          status: 200,
          headers: { date: serverNow.toUTCString() },
        })
    ) as typeof fetch;
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: false, soqlDetails: true },
      output: { verbose: true },
      safety: { redact: ['Email'] },
    });
    const collector = new SfMetricsCollector(sf, config);
    const sessionPlan: SessionPlan = {
      auth: 'sf-cli',
      sfSession: 'target-org',
      targetOrg: 'qa',
      allowUserMismatch: false,
      org: {
        accessToken: '00D000000000001AAA!only-in-memory',
        instanceUrl: 'https://tested.my.salesforce.com',
        username: 'api@example.test',
        orgId: '00D000000000001AAA',
      },
    };
    try {
      const context = await collector.prepare({
        config,
        sessionPlan,
        accessToken: '00D000000000001AAA!only-in-memory',
        instanceUrl: 'https://tested.my.salesforce.com',
        userId: '005000000000001AAA',
      });
      const result = await collector.collect(context, {
        endpoint: '/services/apexrest/contacts/123',
        method: 'GET',
        responseTimeMs: 160,
        elapsedSincePrepareMs: 1000,
      });
      expect(result).toMatchObject({
        status: 'collected',
        soqlExecutions: [
          {
            source: 'endpoint',
            query: 'SELECT Id FROM Contact WHERE Email = [redacted]',
            executionTimeMs: 5,
            timing: 'server',
            rows: 1,
          },
        ],
      });
      expect(result.limits).toBeUndefined();
      expect(result.apiRequests).toBeUndefined();
      expect(calls.some((args) => args[0] === 'limits')).toBe(false);
      await collector.cleanup(context);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
