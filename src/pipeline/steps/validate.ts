/**
 * pipeline/steps/validate.ts
 *
 * Steps that only the `validate` command uses. They live beside the shared
 * pipeline steps so `src/commands/` contains command entrypoints only.
 */

import type { Contract } from '../../contract/schema.js';
import { messageOf } from '../errors.js';
import type { Spec } from './spec.js';
import { SkipPipelineError, type Step } from '../runner.js';
import { callApexRest, fillBodyVariables, fillPathVariables } from '../../salesforce/client.js';
import type { ValidationReport } from '../../report/index.js';
import { evaluateResponse, type ResponseEvaluation } from '../../validation/evaluate.js';
import type { ValidationEvent } from '../../validation/events.js';
import type { RuntimeConfig } from '../../config/resolve.js';
import type { EndpointMetrics, SoqlExecution, ValidationError } from '../../report/index.js';
import type { MetricsCollector, MetricsContext } from '../../sfcli/metrics.js';
import type { SessionPlan } from '../../sfcli/session.js';
import type { SessionHolder } from '../../contract/session.js';
import { hasRequestBodySchema, validateRequestBody } from '../../validator/schema.js';
import { redactFields, redactValidationActual } from '../../report/sanitize.js';

type RequestCompleteEvent = Extract<ValidationEvent, { type: 'request:complete' }>;
type ValidationCompleteEvent = Extract<ValidationEvent, { type: 'validation:complete' }>;

export interface MetricsRuntime {
  collector: MetricsCollector;
  context?: MetricsContext;
}

export const prepareMetrics: Step<
  'prepare-metrics',
  ValidationEvent,
  {
    config: RuntimeConfig;
    sessionPlan: SessionPlan;
    accessToken: string;
    instanceUrl: string;
    identity?: { userId: string };
    metricsAttributionBestEffort?: boolean;
    fixtureQueries?: SoqlExecution[];
    metricsRuntime: MetricsRuntime;
  },
  { metricsContext?: MetricsContext }
> = {
  phase: 'prepare-metrics',
  detail: ({ config }) =>
    config.metrics.enabled
      ? ['Preparing Apex debug trace and API baseline']
      : ['Preparing a short Apex trace for SOQL details'],
  run: async ({
    config,
    sessionPlan,
    accessToken,
    instanceUrl,
    identity,
    metricsAttributionBestEffort,
    fixtureQueries,
    metricsRuntime,
  }) => {
    if (!config.metrics.enabled && !config.metrics.soqlDetails)
      throw new SkipPipelineError('Metrics and verbose SOQL details are disabled.', true);
    if (!identity?.userId) {
      const context: MetricsContext = {
        status: 'unavailable',
        reason: 'The authenticated Salesforce user could not be identified.',
      };
      metricsRuntime.context = context;
      if (config.metrics.enabled && config.metrics.required) throw new Error(context.reason);
      return { metricsContext: context };
    }
    const context = await metricsRuntime.collector.prepare({
      config,
      sessionPlan,
      accessToken,
      instanceUrl,
      userId: identity.userId,
      ...(metricsAttributionBestEffort ? { attributionBestEffort: true } : {}),
      ...(fixtureQueries ? { fixtureQueries } : {}),
    });
    metricsRuntime.context = context;
    if (context.status === 'unavailable' && config.metrics.enabled && config.metrics.required)
      throw new Error(
        `Required metrics could not be prepared: ${context.reason ?? 'unknown error'}`
      );
    return { metricsContext: context };
  },
  success: ({ metricsContext }, { config }) =>
    metricsContext?.status === 'ready'
      ? [config.metrics.enabled ? 'Apex trace flag and baseline ready' : 'Apex SOQL trace ready']
      : [config.metrics.enabled ? 'Metrics unavailable' : 'Verbose SOQL trace unavailable'],
  failure: (error) => `Metrics preparation failed: ${messageOf(error)}`,
};

export const collectMetrics: Step<
  'collect-metrics',
  ValidationEvent,
  {
    config: RuntimeConfig;
    contract: Pick<Contract, 'endpoint' | 'method'>;
    filledEndpoint: string;
    responseTime: number;
    apiRequests?: { used: number; limit: number; remaining: number };
    fixtureQueries?: SoqlExecution[];
    metricsContext?: MetricsContext;
    metricsRuntime: MetricsRuntime;
  },
  { endpointMetrics?: EndpointMetrics; soqlExecutions?: SoqlExecution[] }
> = {
  phase: 'collect-metrics',
  detail: ({ config }) =>
    config.metrics.enabled
      ? ['Waiting for the Apex debug log and parsing governor limits']
      : ['Waiting for the Apex debug log and parsing SOQL events'],
  run: async (
    {
      config,
      contract,
      filledEndpoint,
      responseTime,
      apiRequests,
      fixtureQueries,
      metricsContext,
      metricsRuntime,
    },
    tools
  ) => {
    if (!config.metrics.enabled && !config.metrics.soqlDetails)
      throw new SkipPipelineError('Metrics and verbose SOQL details are disabled.', true);
    let collection: Awaited<ReturnType<MetricsCollector['collect']>>;
    if (!metricsContext) {
      collection = {
        status: 'unavailable',
        reason: 'Metrics preparation did not complete.',
        ...(config.metrics.soqlDetails && config.output.verbose && fixtureQueries?.length
          ? { soqlExecutions: fixtureQueries }
          : {}),
      };
    } else {
      collection = await metricsRuntime.collector.collect(metricsContext, {
        endpoint: filledEndpoint,
        method: contract.method,
        responseTimeMs: responseTime,
        elapsedSincePrepareMs:
          metricsContext.preparedAtMonotonic === undefined
            ? 0
            : performance.now() - metricsContext.preparedAtMonotonic,
      });
    }
    if (
      config.metrics.soqlDetails &&
      config.output.verbose &&
      !collection.soqlExecutions?.length &&
      fixtureQueries?.length
    )
      collection = { ...collection, soqlExecutions: fixtureQueries };
    if (!config.metrics.enabled) {
      if (collection.status === 'unavailable' && config.metrics.soqlDetails)
        tools.note(`Endpoint SOQL details unavailable: ${collection.reason ?? 'unknown error'}`);
      return {
        ...(collection.soqlExecutions?.length ? { soqlExecutions: collection.soqlExecutions } : {}),
      };
    }
    const { soqlExecutions, ...endpointMetrics } = collection;
    if (endpointMetrics.status === 'unavailable' && config.metrics.required)
      throw new Error(
        `Required metrics could not be collected: ${endpointMetrics.reason ?? 'unknown error'}`
      );
    return {
      endpointMetrics: { ...endpointMetrics, ...(apiRequests ? { apiRequests } : {}) },
      ...(soqlExecutions?.length ? { soqlExecutions } : {}),
    };
  },
  success: ({ endpointMetrics, soqlExecutions }, { config }) =>
    endpointMetrics?.status === 'collected'
      ? ['Salesforce metrics collected']
      : !config.metrics.enabled && soqlExecutions?.length
        ? [`Loaded ${soqlExecutions.length} verbose SOQL execution(s)`]
        : !config.metrics.enabled
          ? ['No SOQL events loaded']
          : ['Metrics unavailable'],
  failure: (error) => `Metrics collection failed: ${messageOf(error)}`,
  afterRun: ({ endpointMetrics }, _input, tools) => {
    if (!endpointMetrics) return;
    tools.emit({
      type: 'metrics:complete',
      status: endpointMetrics.status,
      ...(endpointMetrics.reason !== undefined ? { reason: endpointMetrics.reason } : {}),
      ...(endpointMetrics.limits?.cpuTimeMs?.used !== undefined
        ? { cpuTimeMs: endpointMetrics.limits.cpuTimeMs.used }
        : {}),
      ...(endpointMetrics.limits?.soqlQueries?.used !== undefined
        ? { soqlQueries: endpointMetrics.limits.soqlQueries.used }
        : {}),
      ...(endpointMetrics.limits?.dmlStatements?.used !== undefined
        ? { dmlStatements: endpointMetrics.limits.dmlStatements.used }
        : {}),
      ...(endpointMetrics.limits?.heapBytes?.used !== undefined
        ? { heapBytes: endpointMetrics.limits.heapBytes.used }
        : {}),
    });
  },
};

class VariableSubstitutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VariableSubstitutionError';
  }
}

// ---------------------------------------------------------------------------
// Bind fixture values into the endpoint path and request body
// ---------------------------------------------------------------------------

export const bindVariables: Step<
  'variables',
  never,
  {
    contract: Pick<Contract, 'endpoint' | 'method' | 'body' | 'validation'>;
    fixtures: Record<string, string>;
    spec: Spec;
    config: RuntimeConfig;
  },
  { filledEndpoint: string; resolvedBody: Record<string, unknown> | undefined }
> = {
  phase: 'variables',
  detail: () => ['Binding fixture values into the request'],
  run: ({ contract, fixtures, spec, config }) => {
    let filledEndpoint: string;
    try {
      filledEndpoint = fillPathVariables(contract.endpoint, fixtures);
    } catch (error: unknown) {
      throw new VariableSubstitutionError(`Error substituting path variables: ${messageOf(error)}`);
    }

    let resolvedBody: Record<string, unknown> | undefined;
    if (contract.body !== undefined) {
      try {
        resolvedBody = fillBodyVariables(contract.body, fixtures);
      } catch (error: unknown) {
        throw new VariableSubstitutionError(
          `Error substituting body variables: ${messageOf(error)}`
        );
      }
      if (contract.validation?.checkRequestBody ?? config.validation.checkRequestBody) {
        const errors = validateRequestBody(spec, contract.endpoint, contract.method, resolvedBody);
        if (errors.length)
          throw new VariableSubstitutionError(
            `Request body validation failed:\n${errors.map((error) => `${error.field}: ${error.message}`).join('\n')}`
          );
      }
    }

    return { filledEndpoint, resolvedBody };
  },
  success: (_output, { contract }) => {
    const pathVariableCount = (contract.endpoint.match(/\{[^{}]+\}/g) ?? []).length;
    const detail = [
      `${pathVariableCount} path ${pathVariableCount === 1 ? 'variable' : 'variables'} resolved`,
    ];
    if (contract.body !== undefined) detail.push('JSON request body prepared');
    return detail;
  },
  failure: (error) =>
    error instanceof VariableSubstitutionError
      ? error.message
      : `Error substituting request variables: ${messageOf(error)}`,
  afterRun: ({ filledEndpoint, resolvedBody }, { contract, config, spec }, tools) => {
    tools.note(`Calling: ${contract.method} ${filledEndpoint}`);
    if (resolvedBody !== undefined) {
      tools.note('Request body:');
      tools.note(JSON.stringify(redactFields(resolvedBody, config.safety.redact), null, 2));
    }
    if (
      contract.body !== undefined &&
      (contract.validation?.checkRequestBody ?? config.validation.checkRequestBody) &&
      !hasRequestBodySchema(spec, contract.endpoint, contract.method)
    )
      tools.note('No request body schema is defined; request body validation skipped.');
  },
};

// ---------------------------------------------------------------------------
// Call the Apex REST endpoint
// ---------------------------------------------------------------------------

export const callEndpoint: Step<
  'request',
  RequestCompleteEvent,
  {
    contract: Pick<Contract, 'method' | 'expectedStatus' | 'validation'>;
    filledEndpoint: string;
    resolvedBody: Record<string, unknown> | undefined;
    accessToken: string;
    instanceUrl: string;
    config: RuntimeConfig;
    sessionHolder?: SessionHolder;
  },
  {
    statusCode: number;
    responseBody: string;
    responseTime: number;
    apiRequests?: { used: number; limit: number; remaining: number };
  }
> = {
  phase: 'request',
  detail: ({ contract, filledEndpoint }) => [
    `${contract.method} ${filledEndpoint}`,
    'Waiting for response...',
  ],
  run: async (
    { contract, filledEndpoint, resolvedBody, accessToken, instanceUrl, config, sessionHolder },
    tools
  ) => {
    const send = (token: string, url: string): ReturnType<typeof callApexRest> =>
      callApexRest(
        {
          instanceUrl: url,
          endpoint: filledEndpoint,
          method: contract.method,
          accessToken: token,
          timeoutMs: config.org.timeoutMs,
          retries: config.run.retries,
          ...(resolvedBody !== undefined ? { body: resolvedBody } : {}),
        },
        (attempt) => {
          if (config.output.verbose) tools.note(`Retrying GET request (attempt ${attempt})`);
        }
      );
    // Another work item may already have refreshed the shared session.
    const latest = sessionHolder?.current();
    const token = latest?.accessToken ?? accessToken;
    let result = await send(token, latest?.instanceUrl ?? instanceUrl);
    // Salesforce rejects an expired session before running anything, so one
    // shared refresh and one retry is safe. Skip it when the contract expects 401.
    if (
      result.statusCode === 401 &&
      sessionHolder &&
      !expectsStatus(
        contract.validation?.expectedStatus ??
          contract.expectedStatus ??
          config.validation.expectedStatus,
        401
      )
    ) {
      const fresh = await sessionHolder.refresh(token);
      result = await send(fresh.accessToken, fresh.instanceUrl);
    }
    tools.emit({
      type: 'request:complete',
      statusCode: result.statusCode,
      responseTime: result.responseTime,
    });
    return {
      statusCode: result.statusCode,
      responseBody: result.body,
      responseTime: result.responseTime,
      ...(result.apiUsage
        ? {
            apiRequests: {
              ...result.apiUsage,
              remaining: Math.max(0, result.apiUsage.limit - result.apiUsage.used),
            },
          }
        : {}),
    };
  },
  success: ({ statusCode, responseTime }) => [
    `HTTP ${statusCode} in ${responseTime.toFixed(2)} ms`,
  ],
  failure: (error) => `Request failed: ${messageOf(error)}`,
  afterRun: ({ statusCode, responseTime, responseBody }, { config }, tools) => {
    tools.note(`Response: HTTP ${statusCode} in ${responseTime.toFixed(2)} ms`);
    if (responseBody.trim()) {
      try {
        tools.note('Response body:');
        tools.note(
          JSON.stringify(redactFields(JSON.parse(responseBody), config.safety.redact), null, 2)
        );
      } catch {
        tools.note(`Response body:\n${responseBody}`);
      }
    } else {
      tools.note('Response body: (empty)');
    }
  },
};

// ---------------------------------------------------------------------------
// Check the response against the schema and the expected status
// ---------------------------------------------------------------------------

export const checkResponse: Step<
  'response-validation',
  ValidationCompleteEvent,
  {
    contract: Pick<
      Contract,
      'endpoint' | 'method' | 'expectedStatus' | 'validation' | 'thresholds'
    >;
    config: RuntimeConfig;
    spec: Spec;
    statusCode: number;
    responseBody: string;
    responseTime: number;
    specWarnings: import('../../report/index.js').ValidationError[];
    endpointMetrics?: EndpointMetrics;
    authWarnings: ValidationError[];
  },
  { evaluation: ResponseEvaluation }
> = {
  phase: 'response-validation',
  detail: () => ['Checking the response against the status-code schema'],
  run: ({
    contract,
    spec,
    statusCode,
    responseBody,
    responseTime,
    config,
    specWarnings,
    endpointMetrics,
    authWarnings,
  }) => {
    const evaluated = evaluateResponse({
      spec,
      endpoint: contract.endpoint,
      method: contract.method,
      statusCode,
      body: responseBody,
      expectedStatus:
        contract.validation?.expectedStatus ??
        contract.expectedStatus ??
        config.validation.expectedStatus,
      allowExtraFields: contract.validation?.allowExtraFields ?? config.validation.allowExtraFields,
    });
    const limits = contract.thresholds?.responseTimeMs ?? config.thresholds.responseTimeMs;
    const threshold = checkResponseTime(responseTime, limits.warn, limits.fail);
    const toolError = !evaluated.valid && !evaluated.contractFailure;
    const responseThresholds = threshold
      ? {
          valid: false as const,
          contractFailure: !toolError,
          errors: [...(evaluated.valid ? [] : evaluated.errors), threshold],
        }
      : evaluated;
    const metricThresholds = [
      ...checkMetricThresholds(endpointMetrics, config),
      ...metricsWarnings(endpointMetrics, config),
    ];
    const thresholdEvaluation = metricThresholds.length
      ? {
          valid: false as const,
          contractFailure: !toolError,
          errors: [
            ...(responseThresholds.valid ? [] : responseThresholds.errors),
            ...metricThresholds,
          ],
          warnings: responseThresholds.warnings ?? [],
        }
      : responseThresholds;
    const evaluation = applyFailurePolicy(thresholdEvaluation, config);
    const independentWarnings = [...specWarnings, ...authWarnings];
    const metricsUnavailable =
      endpointMetrics?.status === 'unavailable'
        ? [
            {
              category: 'metrics' as const,
              field: 'metrics',
              message: `Salesforce metrics unavailable: ${endpointMetrics.reason ?? 'unknown error'}`,
            },
          ]
        : [];
    const collectedWarnings = [...independentWarnings, ...metricsUnavailable];
    if (collectedWarnings.length === 0) return { evaluation };
    const warningsPromoted =
      config.validation.warningsAsErrors || config.failOn.includes('warnings');
    // Metrics availability and auth mismatch are informational and never
    // change a contract result. Spec warnings retain the existing promotion.
    const promotedSpecWarnings = specWarnings.length > 0 && warningsPromoted && !toolError;
    if (promotedSpecWarnings) {
      const existing = evaluation.valid ? [] : evaluation.errors;
      return {
        evaluation: {
          valid: false,
          contractFailure: true,
          errors: [...existing, ...specWarnings],
          warnings: [...(evaluation.warnings ?? []), ...authWarnings, ...metricsUnavailable],
        },
      };
    }
    return {
      evaluation: {
        ...evaluation,
        warnings: [...(evaluation.warnings ?? []), ...collectedWarnings],
      },
    };
  },
  success: () => ['Schema check passed'],
  // Violations are a result, not a tool failure: report the phase as failed
  // but keep going so the report is still built.
  softFailure: ({ evaluation }) => {
    if (evaluation.valid) return undefined;
    const count = evaluation.errors.length;
    return `${count} schema ${count === 1 ? 'violation' : 'violations'} found`;
  },
  failure: (error) => `Error: ${messageOf(error)}`,
  afterRun: ({ evaluation }, _input, tools) => {
    tools.emit({
      type: 'validation:complete',
      passed: evaluation.valid,
      errorCount: evaluation.valid ? 0 : evaluation.errors.length,
    });
  },
};

// ---------------------------------------------------------------------------
// Build the report
// ---------------------------------------------------------------------------

export const buildReport: Step<
  'report',
  never,
  {
    contract: Pick<Contract, 'endpoint' | 'method'>;
    config: RuntimeConfig;
    statusCode: number;
    responseTime: number;
    evaluation: ResponseEvaluation;
    soqlExecutions?: SoqlExecution[];
    fixtureQueries?: SoqlExecution[];
    endpointMetrics?: EndpointMetrics;
  },
  { report: ValidationReport }
> = {
  phase: 'report',
  detail: () => ['Writing validation report'],
  run: ({
    contract,
    statusCode,
    responseTime,
    evaluation,
    config,
    fixtureQueries,
    endpointMetrics,
    soqlExecutions,
  }) => ({
    report: {
      spec_endpoint: contract.endpoint,
      endpoint_method: contract.method,
      response_code: statusCode,
      response_time: responseTime,
      isValid: evaluation.valid,
      errors: evaluation.valid
        ? []
        : redactValidationActual(evaluation.errors, config.safety.redact),
      warnings: redactValidationActual(evaluation.warnings ?? [], config.safety.redact),
      ...(config.output.verbose && (soqlExecutions?.length || fixtureQueries?.length)
        ? { soqlExecutions: soqlExecutions?.length ? soqlExecutions : fixtureQueries }
        : {}),
      ...(endpointMetrics ? { metrics: endpointMetrics } : {}),
    },
  }),
  success: () => ['Report ready'],
  failure: (error) => `Error: ${messageOf(error)}`,
};

export function applyFailurePolicy(
  evaluation: ResponseEvaluation,
  config: RuntimeConfig
): ResponseEvaluation {
  if (evaluation.valid || !evaluation.contractFailure) return evaluation;
  const failOn = new Set<string>(config.failOn);
  if (config.validation.warningsAsErrors) failOn.add('warnings');
  const errors: import('../../report/index.js').ValidationError[] = [];
  const warnings: import('../../report/index.js').ValidationError[] = [];
  for (const error of evaluation.errors) {
    const category = error.category ?? 'schema';
    if (error.rule === 'threshold-warning') {
      if (config.validation.warningsAsErrors || failOn.has('warnings')) errors.push(error);
      else warnings.push(error);
    } else if (failOn.has(category)) errors.push(error);
    else warnings.push(error);
  }
  return errors.length
    ? { ...evaluation, valid: false, errors, warnings }
    : { valid: true, warnings };
}

export function checkMetricThresholds(
  metrics: EndpointMetrics | undefined,
  config: RuntimeConfig
): ValidationError[] {
  if (metrics?.status !== 'collected') return [];
  const rules = [
    ['cpuTimeMs', 'cpuTimeMs', 'ms'],
    ['soqlQueries', 'soqlQueries', 'queries'],
    ['heapBytes', 'heapBytes', 'bytes'],
  ] as const;
  const errors: ValidationError[] = [];
  for (const [setting, metric, unit] of rules) {
    const value = metrics.limits?.[metric]?.used;
    const threshold = config.metrics.thresholds[setting];
    if (value === undefined) continue;
    if (threshold.fail !== undefined && value > threshold.fail) {
      errors.push({
        field: `metrics.${setting}`,
        category: 'threshold',
        message: `Salesforce ${setting} ${value} ${unit} exceeded failure threshold ${threshold.fail} ${unit}`,
        expected: `<= ${threshold.fail} ${unit}`,
        actual: `${value} ${unit}`,
      });
    } else if (threshold.warn !== undefined && value > threshold.warn) {
      errors.push({
        field: `metrics.${setting}`,
        category: 'threshold',
        rule: 'threshold-warning',
        message: `Salesforce ${setting} ${value} ${unit} exceeded warning threshold ${threshold.warn} ${unit}`,
        expected: `<= ${threshold.warn} ${unit}`,
        actual: `${value} ${unit}`,
      });
    }
  }
  return errors;
}

export function metricsWarnings(
  metrics: EndpointMetrics | undefined,
  config: RuntimeConfig
): ValidationError[] {
  if (metrics?.status !== 'collected' || !metrics.limits) return [];
  const warnings: ValidationError[] = [];
  for (const [key, usage] of Object.entries(metrics.limits)) {
    if (usage.percent === undefined || usage.percent < config.metrics.warnAtPercent) continue;
    warnings.push({
      field: `metrics.${key}`,
      category: 'threshold',
      rule: 'threshold-warning',
      message: `${key} governor limit usage reached ${usage.percent.toFixed(2)}% (warning at ${config.metrics.warnAtPercent}%)`,
      expected: `< ${config.metrics.warnAtPercent}%`,
      actual: `${usage.percent.toFixed(2)}%`,
    });
  }
  return warnings;
}

export function checkResponseTime(
  responseTimeMs: number,
  warn?: number,
  fail?: number
): import('../../report/index.js').ValidationError | undefined {
  if (fail !== undefined && responseTimeMs > fail)
    return {
      field: 'response_time',
      category: 'threshold',
      message: `Response time ${responseTimeMs.toFixed(2)} ms exceeded failure threshold ${fail} ms`,
      expected: `<= ${fail} ms`,
      actual: `${responseTimeMs.toFixed(2)} ms`,
    };
  if (warn !== undefined && responseTimeMs > warn)
    return {
      field: 'response_time',
      category: 'threshold',
      rule: 'threshold-warning',
      message: `Response time ${responseTimeMs.toFixed(2)} ms exceeded warning threshold ${warn} ms`,
      expected: `<= ${warn} ms`,
      actual: `${responseTimeMs.toFixed(2)} ms`,
    };
  return undefined;
}

function expectsStatus(expected: Contract['expectedStatus'] | undefined, status: number): boolean {
  if (expected === undefined || expected === '2xx') return false;
  return Array.isArray(expected) ? expected.includes(status) : expected === status;
}
