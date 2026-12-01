import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';
import type { ValidationPhase } from '../src/config/types.js';
import { collectMetrics, prepareMetrics } from '../src/commands/validate-steps.js';
import type { ValidationEvent } from '../src/validation/events.js';
import { Pipeline } from '../src/pipeline/runner.js';
import type { Step } from '../src/pipeline/runner.js';
import type { MetricsCollector, MetricsContext } from '../src/sfcli/metrics.js';
import type { SessionPlan } from '../src/sfcli/session.js';

describe('metrics pipeline phases', () => {
  it('marks both disabled metrics phases skipped and continues the request pipeline', async () => {
    const config = ConfigSchema.parse({ schemaVersion: 1 });
    let called = 0;
    const collector = fakeCollector({
      async prepare() {
        called += 1;
        return { status: 'ready' };
      },
    });
    const metricsRuntime = { collector };
    const init = makeInit(config, metricsRuntime);
    const requestStep: Step<
      ValidationPhase,
      ValidationEvent,
      object,
      {
        contract: { endpoint: string; method: 'GET' };
        responseTime: number;
      }
    > = {
      phase: 'request',
      run: () => ({
        contract: { endpoint: '/services/apexrest/test', method: 'GET' },
        responseTime: 10,
      }),
      failure: () => 'request failed',
    };
    const pipeline = Pipeline.create<ValidationPhase, ValidationEvent, typeof init>()
      .then(prepareMetrics)
      .then(requestStep)
      .then(collectMetrics);
    const events: ValidationEvent[] = [];
    const result = await pipeline.run(init, {
      emit: (event) => events.push(event as ValidationEvent),
      note: () => undefined,
      diagnostic: () => undefined,
    });
    expect(result.ok).toBe(true);
    expect(
      events.filter((event) => event.type === 'phase:skip').map((event) => event.phase)
    ).toEqual(['prepare-metrics', 'collect-metrics']);
    expect(called).toBe(0);
  });

  it('keeps optional collection failure as unavailable metrics and required failure as a tool error', async () => {
    const optionalConfig = ConfigSchema.parse({ schemaVersion: 1, metrics: { enabled: true } });
    const optionalRuntime = {
      collector: fakeCollector({
        async prepare(): Promise<MetricsContext> {
          return { status: 'unavailable', reason: 'missing trace permission' };
        },
        async collect(): Promise<{ status: 'unavailable'; reason: string }> {
          return { status: 'unavailable', reason: 'missing trace permission' };
        },
      }),
    };
    const prepared = await prepareMetrics.run(
      {
        ...makeInit(optionalConfig, optionalRuntime),
        identity: { userId: '005000000000001AAA' },
      },
      { emit: () => undefined, note: () => undefined }
    );
    expect(prepared.metricsContext).toMatchObject({ status: 'unavailable' });
    const collected = await collectMetrics.run(
      {
        config: optionalConfig,
        contract: { endpoint: '/services/apexrest/test', method: 'GET' },
        responseTime: 10,
        metricsContext: prepared.metricsContext,
        metricsRuntime: optionalRuntime,
      },
      { emit: () => undefined, note: () => undefined }
    );
    expect(collected.endpointMetrics).toMatchObject({ status: 'unavailable' });

    const requiredConfig = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: true, required: true },
    });
    await expect(
      prepareMetrics.run(
        {
          ...makeInit(requiredConfig, optionalRuntime),
          identity: { userId: '005000000000001AAA' },
        },
        { emit: () => undefined, note: () => undefined }
      )
    ).rejects.toThrow(/Required metrics could not be prepared/);
  });

  it('collects verbose SOQL details with metrics disabled without emitting metrics', async () => {
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      output: { verbose: true },
      metrics: { soqlDetails: true },
    });
    const fixtureQueries = [
      {
        source: 'fixture' as const,
        label: 'contactId',
        query: 'SELECT Id FROM Contact',
        executionTimeMs: 12,
        timing: 'client-round-trip' as const,
        rows: 1,
      },
    ];
    const soqlExecutions = [
      ...fixtureQueries,
      {
        source: 'endpoint' as const,
        query: 'SELECT Id FROM Contact',
        executionTimeMs: 3,
        timing: 'server' as const,
        rows: 1,
      },
    ];
    const runtime = {
      collector: fakeCollector({
        async prepare() {
          return { status: 'ready' };
        },
        async collect() {
          return { status: 'collected', soqlExecutions };
        },
      }),
    };
    const prepared = await prepareMetrics.run(
      {
        ...makeInit(config, runtime),
        fixtureQueries,
      },
      { emit: () => undefined, note: () => undefined }
    );
    expect(prepared.metricsContext).toMatchObject({ status: 'ready' });
    const collected = await collectMetrics.run(
      {
        config,
        contract: { endpoint: '/services/apexrest/test', method: 'GET' },
        responseTime: 10,
        fixtureQueries,
        metricsContext: prepared.metricsContext,
        metricsRuntime: runtime,
      },
      { emit: () => undefined, note: () => undefined }
    );
    expect(collected.endpointMetrics).toBeUndefined();
    expect(collected.soqlExecutions).toEqual(soqlExecutions);
  });
});

function makeInit(
  config: ReturnType<typeof ConfigSchema.parse>,
  metricsRuntime: { collector: MetricsCollector }
) {
  const sessionPlan: SessionPlan = {
    auth: 'jwt',
    sfSession: 'bridge',
    targetOrg: null,
    allowUserMismatch: false,
  };
  return {
    config,
    sessionPlan,
    accessToken: 'memory-only-token',
    instanceUrl: 'https://example.my.salesforce.com',
    identity: { userId: '005000000000001AAA' },
    metricsRuntime,
  };
}

function fakeCollector(overrides: Partial<MetricsCollector> = {}): MetricsCollector {
  return {
    async prepare() {
      return { status: 'ready' };
    },
    async collect() {
      return { status: 'collected' };
    },
    async cleanup() {},
    ...overrides,
  };
}
