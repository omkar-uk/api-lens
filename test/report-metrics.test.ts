import { describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';
import { checkResponse } from '../src/commands/validate-steps.js';
import type { Spec } from '../src/pipeline/steps/spec.js';
import {
  checkMetricThresholds,
  metricsWarnings,
  applyFailurePolicy,
} from '../src/commands/validate-steps.js';
import { renderJUnit } from '../src/report/junit.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { printReport, type ValidationReport } from '../src/report/index.js';
import { applyValidationEvent, initialUiState } from '../src/tui/state.js';
import type { RunOutcome } from '../src/validation/events.js';

describe('metrics reports and thresholds', () => {
  it('does not reclassify a tool error when metric or response thresholds are present', () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      thresholds: { responseTimeMs: { fail: 10 } },
      metrics: { thresholds: { cpuTimeMs: { fail: 1 } } },
    });
    const spec = {
      paths: {
        '/services/apexrest/test': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { type: 'object' } } },
              },
            },
          },
        },
      },
    } as unknown as Spec;
    const result = checkResponse.run({
      contract: { endpoint: '/services/apexrest/test', method: 'GET' },
      config,
      spec,
      statusCode: 200,
      responseBody: 'not-json',
      responseTime: 50,
      specWarnings: [],
      authWarnings: [],
      endpointMetrics: {
        status: 'collected',
        limits: { cpuTimeMs: { used: 2, limit: 100, percent: 2 } },
      },
    });
    expect(result.evaluation).toMatchObject({ valid: false, contractFailure: false });
  });

  it('applies metric thresholds through failOn and keeps tool errors from being downgraded', () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: {
        thresholds: {
          cpuTimeMs: { warn: 500, fail: 900 },
          soqlQueries: { warn: 50, fail: 90 },
        },
      },
    });
    const metrics = {
      status: 'collected' as const,
      limits: {
        cpuTimeMs: { used: 1000, limit: 10000, percent: 10 },
        soqlQueries: { used: 51, limit: 100, percent: 51 },
      },
    };
    const thresholdErrors = [
      ...checkMetricThresholds(metrics, config),
      ...metricsWarnings(metrics, config),
    ];
    expect(thresholdErrors.map((error) => error.field)).toEqual([
      'metrics.cpuTimeMs',
      'metrics.soqlQueries',
    ]);
    expect(thresholdErrors[0]?.category).toBe('threshold');
    expect(thresholdErrors[1]?.rule).toBe('threshold-warning');

    const thresholdEvaluation = applyFailurePolicy(
      { valid: false, contractFailure: true, errors: thresholdErrors },
      config
    );
    expect(thresholdEvaluation.valid).toBe(false);

    const relaxed = ConfigSchema.parse({ schemaVersion: 1, failOn: ['schema'] });
    const downgraded = applyFailurePolicy(
      { valid: false, contractFailure: true, errors: thresholdErrors },
      relaxed
    );
    expect(downgraded.valid).toBe(true);
    expect(downgraded.warnings).toHaveLength(2);

    const toolError = applyFailurePolicy(
      { valid: false, contractFailure: false, errors: thresholdErrors },
      relaxed
    );
    expect(toolError.valid).toBe(false);
    expect(toolError.errors).toEqual(thresholdErrors);
  });

  it('prints collected and unavailable metrics in plain output with ASCII support', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      printReport(
        report(
          {
            status: 'collected',
            serverDurationMs: 135,
            limits: {
              cpuTimeMs: { used: 4500, limit: 10000, percent: 45 },
              soqlQueries: { used: 10, limit: 100, percent: 10 },
              dmlStatements: { used: 1, limit: 150, percent: 0.67 },
              heapBytes: { used: 2048, limit: 6000000, percent: 0.03 },
            },
            apiRequests: { used: 3, limit: 15000, remaining: 14997 },
          },
          [],
          [
            {
              source: 'fixture',
              label: 'contactId',
              query: 'SELECT Id FROM Contact WHERE Email = [redacted]',
              executionTimeMs: 24.5,
              timing: 'client-round-trip',
              rows: 1,
            },
            {
              source: 'endpoint',
              query: 'SELECT Id FROM Account',
              executionTimeMs: 3,
              timing: 'server',
              rows: 2,
            },
          ]
        ),
        { ascii: true, verbose: true }
      );
      const collected = log.mock.calls.map(([line]) => String(line)).join('\n');
      expect(collected).toContain('METRICS');
      expect(collected).toContain('Server time');
      expect(collected).toContain('3/15000 used, 14997 remaining');
      expect(collected).toContain('+ PASS');
      expect(collected).toContain('SOQL QUERIES');
      expect(collected).toContain('24.50 ms round-trip');
      expect(collected).toContain('SELECT Id FROM Account');

      log.mockClear();
      printReport(report({ status: 'unavailable', reason: 'sf offline' }), { ascii: false });
      const unavailable = log.mock.calls.map(([line]) => String(line)).join('\n');
      expect(unavailable).toContain('✓ PASS');
      expect(unavailable).toContain('Unavailable: sf offline');
    } finally {
      log.mockRestore();
    }
  });

  it('writes metrics properties and escaped metrics warnings to JUnit', () => {
    const outcome: RunOutcome = {
      kind: 'report',
      report: report(
        {
          status: 'unavailable',
          reason: 'not <ready> & waiting',
          attribution: 'ambiguous',
          logId: '07L<>&',
        },
        [
          {
            category: 'metrics',
            field: 'metrics',
            message: 'collection failed <offline> & retry',
          },
        ],
        [
          {
            source: 'endpoint',
            query: 'SELECT Id FROM Account WHERE Name = [redacted] & Active = true',
            executionTimeMs: 2,
            timing: 'server',
            rows: 1,
          },
        ]
      ),
      contractFailure: false,
      exitCode: 0,
    };
    const junit = renderJUnit([{ name: 'contract<&', outcome }]);
    expect(junit).toContain('<properties>');
    expect(junit).toContain('name="metrics.status" value="unavailable"');
    expect(junit).toContain('not &lt;ready&gt; &amp; waiting');
    expect(junit).toContain('07L&lt;&gt;&amp;');
    expect(junit).toContain('name="soqlExecutions.1.query"');
    expect(junit).toContain('SELECT Id FROM Account WHERE Name = [redacted] &amp; Active = true');
    expect(junit).toContain(
      '<system-out>metrics: collection failed &lt;offline&gt; &amp; retry</system-out>'
    );
    expect(junit).not.toContain('<failure');
  });

  it('includes verbose SOQL details in Markdown reports', () => {
    const outcome: RunOutcome = {
      kind: 'report',
      report: report(
        { status: 'collected' },
        [],
        [
          {
            source: 'endpoint',
            query: 'SELECT Id FROM Account WHERE Name = [redacted]',
            executionTimeMs: 2.25,
            timing: 'server',
            rows: 1,
          },
        ]
      ),
      contractFailure: false,
      exitCode: 0,
    };
    const markdown = renderMarkdown([{ name: 'contract.yaml', outcome }], {
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      version: '0.1.0',
    });
    expect(markdown).toContain('## Verbose SOQL Details');
    expect(markdown).toContain('2.25 ms (server)');
    expect(markdown).toContain('SELECT Id FROM Account');
  });

  it('renders generation metadata in the Markdown footer', () => {
    const outcome: RunOutcome = {
      kind: 'report',
      report: report({ status: 'unavailable', reason: 'disabled' }),
      contractFailure: false,
      exitCode: 0,
    };
    const markdown = renderMarkdown([{ name: 'contract.yaml', outcome }], {
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      version: '0.1.0',
    });
    const generatedAt = markdown.indexOf('Generated: 2026-01-01 00:00:00 UTC');
    expect(generatedAt).toBeGreaterThan(markdown.indexOf('## Summary'));
    expect(generatedAt).toBeGreaterThan(markdown.indexOf('## Validation Details'));
    expect(markdown.indexOf('API Lens version: 0.1.0')).toBeGreaterThan(generatedAt);
    expect(markdown.endsWith('Generated: 2026-01-01 00:00:00 UTC  \nAPI Lens version: 0.1.0')).toBe(
      true
    );
  });

  it('writes verbose query properties to JUnit even when metrics are disabled', () => {
    const outcome: RunOutcome = {
      kind: 'report',
      report: {
        spec_endpoint: '/services/apexrest/test',
        endpoint_method: 'GET',
        response_code: 200,
        response_time: 20,
        isValid: true,
        errors: [],
        warnings: [],
        soqlExecutions: [
          {
            source: 'fixture',
            label: 'contactId',
            query: 'SELECT Id FROM Contact',
            executionTimeMs: 11,
            timing: 'client-round-trip',
            rows: 1,
          },
        ],
      },
      contractFailure: false,
      exitCode: 0,
    };
    const junit = renderJUnit([{ name: 'contract.yaml', outcome }]);
    expect(junit).toContain('name="soqlExecutions.1.executionTimeMs" value="11"');
    expect(junit).toContain('name="soqlExecutions.1.query" value="SELECT Id FROM Contact"');
    expect(junit).not.toContain('metrics.status');
  });

  it('stores a metrics completion event in the pure TUI state', () => {
    const state = applyValidationEvent(initialUiState(), {
      type: 'metrics:complete',
      status: 'collected',
      cpuTimeMs: 120,
      soqlQueries: 4,
      heapBytes: 8192,
    });
    expect(state.metrics).toEqual({
      status: 'collected',
      cpuTimeMs: 120,
      soqlQueries: 4,
      heapBytes: 8192,
    });
    expect(state.phases.map((phase) => phase.id)).toContain('prepare-metrics');
    expect(state.phases.map((phase) => phase.id)).toContain('collect-metrics');
  });
});

function report(
  metrics: NonNullable<ValidationReport['metrics']>,
  warnings: ValidationReport['warnings'] = [],
  soqlExecutions?: NonNullable<ValidationReport['soqlExecutions']>
): ValidationReport {
  return {
    spec_endpoint: '/services/apexrest/test',
    endpoint_method: 'GET',
    response_code: 200,
    response_time: 20,
    isValid: true,
    errors: [],
    warnings,
    ...(soqlExecutions ? { soqlExecutions } : {}),
    metrics,
  };
}
