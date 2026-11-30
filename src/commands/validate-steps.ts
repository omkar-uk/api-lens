/**
 * commands/validate-steps.ts
 *
 * Steps that only the `validate` command uses. The steps shared with other
 * commands live in src/pipeline/steps/.
 */

import type { Contract } from '../contract/schema.js';
import { messageOf } from '../pipeline/errors.js';
import type { Spec } from '../pipeline/steps/spec.js';
import type { Step } from '../pipeline/runner.js';
import { callApexRest, fillBodyVariables, fillPathVariables } from '../salesforce/client.js';
import type { ValidationReport } from '../report/index.js';
import { evaluateResponse, type ResponseEvaluation } from '../validation/evaluate.js';
import type { ValidationEvent } from '../validation/events.js';
import type { RuntimeConfig } from '../config/resolve.js';
import { hasRequestBodySchema, validateRequestBody } from '../validator/schema.js';
import { redactFields, redactValidationActual } from '../report/sanitize.js';

type RequestCompleteEvent = Extract<ValidationEvent, { type: 'request:complete' }>;
type ValidationCompleteEvent = Extract<ValidationEvent, { type: 'validation:complete' }>;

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
    contract: Pick<Contract, 'method'>;
    filledEndpoint: string;
    resolvedBody: Record<string, unknown> | undefined;
    accessToken: string;
    instanceUrl: string;
    config: RuntimeConfig;
  },
  { statusCode: number; responseBody: string; responseTime: number }
> = {
  phase: 'request',
  detail: ({ contract, filledEndpoint }) => [
    `${contract.method} ${filledEndpoint}`,
    'Waiting for response...',
  ],
  run: async (
    { contract, filledEndpoint, resolvedBody, accessToken, instanceUrl, config },
    tools
  ) => {
    const result = await callApexRest(
      {
        instanceUrl,
        endpoint: filledEndpoint,
        method: contract.method,
        accessToken,
        timeoutMs: config.org.timeoutMs,
        retries: config.run.retries,
        ...(resolvedBody !== undefined ? { body: resolvedBody } : {}),
      },
      (attempt) => {
        if (config.output.verbose) tools.note(`Retrying GET request (attempt ${attempt})`);
      }
    );
    tools.emit({
      type: 'request:complete',
      statusCode: result.statusCode,
      responseTime: result.responseTime,
    });
    return {
      statusCode: result.statusCode,
      responseBody: result.body,
      responseTime: result.responseTime,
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
    specWarnings: import('../report/index.js').ValidationError[];
  },
  { evaluation: ResponseEvaluation }
> = {
  phase: 'response-validation',
  detail: () => ['Checking the response against the status-code schema'],
  run: ({ contract, spec, statusCode, responseBody, responseTime, config, specWarnings }) => {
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
    const withThreshold = threshold
      ? {
          valid: false as const,
          contractFailure: true,
          errors: [...(evaluated.valid ? [] : evaluated.errors), threshold],
        }
      : evaluated;
    const evaluation = applyFailurePolicy(withThreshold, config);
    if (specWarnings.length === 0) return { evaluation };
    const warningsPromoted =
      config.validation.warningsAsErrors || config.failOn.includes('warnings');
    if (warningsPromoted) {
      const existing = evaluation.valid ? [] : evaluation.errors;
      return {
        evaluation: {
          valid: false,
          contractFailure: true,
          errors: [...existing, ...specWarnings],
          warnings: evaluation.warnings ?? [],
        },
      };
    }
    return {
      evaluation: { ...evaluation, warnings: [...(evaluation.warnings ?? []), ...specWarnings] },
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
  },
  { report: ValidationReport }
> = {
  phase: 'report',
  detail: () => ['Writing validation report'],
  run: ({ contract, statusCode, responseTime, evaluation, config }) => ({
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
  const errors: import('../report/index.js').ValidationError[] = [];
  const warnings: import('../report/index.js').ValidationError[] = [];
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

export function checkResponseTime(
  responseTimeMs: number,
  warn?: number,
  fail?: number
): import('../report/index.js').ValidationError | undefined {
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
