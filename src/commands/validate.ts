import { z } from 'zod';
import { loadYaml } from '../config/yaml-loader.js';
import { loadOpenAPISpec } from '../spec/loader.js';
import { validateRoute, validateResponse } from '../validator/schema.js';
import { getAuthCredentials, loadAuthOptionsFromEnv } from '../auth/jwt.js';
import { ExitCode } from '../constants.js';
import {
  fetchFixtures,
  fillPathVariables,
  fillBodyVariables,
  callApexRest,
  NoTestDataError,
} from '../salesforce/client.js';
import type { ValidationReport, ValidationError } from '../report/index.js';
import type { RunOutcome, ValidationEvent, ValidationPhase } from '../validation/events.js';
import { ConsolePresenter, type ValidationPresenter } from '../validation/presenter.js';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface ValidateOptions {
  verbose?: boolean;
  json?: boolean;
  /** Use ASCII markers in plain output. */
  ascii?: boolean;
  /**
   * Optional presentation layer. When omitted, the command preserves its
   * original console behaviour. The CLI injects a TUI presenter only when the
   * terminal is interactive.
   */
  presenter?: ValidationPresenter;
}

// ---------------------------------------------------------------------------
// Contract schema
// ---------------------------------------------------------------------------

const ContractSchema = z.object({
  spec: z.string().describe('Path to OpenAPI specification file'),
  endpoint: z.string().describe('Apex REST endpoint path (e.g. /services/apexrest/contacts)'),
  method: z.enum(['GET', 'PUT', 'POST', 'DELETE']).describe('HTTP method'),
  fixtures: z
    .record(
      z.string(),
      z.object({
        soql: z.string(),
        field: z.string(),
      })
    )
    .default({}),
  body: z.record(z.string(), z.unknown()).optional().describe('Optional JSON request body'),
  expectedStatus: z
    .number()
    .int()
    .optional()
    .describe('Expected HTTP status code. Defaults to any 2xx. Use for negative tests.'),
});

type Contract = z.infer<typeof ContractSchema>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class VariableSubstitutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VariableSubstitutionError';
  }
}

interface StageSuccess<T> {
  ok: true;
  value: T;
}

interface StageFailure {
  ok: false;
  message: string;
}

type StageResult<T> = StageSuccess<T> | StageFailure;

/**
 * Orchestrates the full validation pipeline for a single contract file.
 */
export async function validateCommand(
  contractFile: string,
  options: ValidateOptions
): Promise<void> {
  let presenter: ValidationPresenter = options.presenter ?? new ConsolePresenter(options);

  try {
    presenter.start({ contractFile });
  } catch {
    // A failed presentation layer must never prevent validation.
    presenter = new ConsolePresenter(options);
    presenter.start({ contractFile });
  }

  let outcome: RunOutcome;
  try {
    outcome = await executePipeline(contractFile, options, presenter);
  } catch (error: unknown) {
    const message = `Error: ${messageOf(error)}`;
    try {
      presenter.diagnostic(message);
    } catch {
      // Ignore presentation failures.
    }
    outcome = { kind: 'error', phase: null, message, exitCode: ExitCode.TOOL_ERROR };
  }

  if (outcome.exitCode !== ExitCode.SUCCESS) {
    process.exitCode = outcome.exitCode;
  }

  try {
    await presenter.finish(outcome);
  } catch {
    // Rendering failures must not change the validation result.
  } finally {
    try {
      presenter.dispose();
    } catch {
      // Nothing else can be restored.
    }
  }
}

async function executePipeline(
  contractFile: string,
  options: ValidateOptions,
  presenter: ValidationPresenter
): Promise<RunOutcome> {
  const emit = (event: ValidationEvent): void => {
    try {
      presenter.emit(event);
    } catch {
      // Presentation must never abort validation.
    }
  };

  const note = (message: string): void => {
    try {
      presenter.note(message);
    } catch {
      // Ignore presentation failures.
    }
  };

  const fail = (phase: ValidationPhase, message: string): RunOutcome => {
    try {
      presenter.diagnostic(message);
    } catch {
      // Ignore presentation failures.
    }
    return { kind: 'error', phase, message, exitCode: ExitCode.TOOL_ERROR };
  };

  const stage = async <T>(
    phase: ValidationPhase,
    detail: string[] | undefined,
    action: () => Promise<T> | T,
    onError: (error: unknown) => string,
    onSuccess?: (value: T) => string[] | undefined
  ): Promise<StageResult<T>> => {
    const started = performance.now();
    emit({ type: 'phase:start', phase, ...(detail !== undefined ? { detail } : {}) });
    try {
      const value = await action();
      const successDetail = onSuccess?.(value);
      emit({
        type: 'phase:success',
        phase,
        duration: performance.now() - started,
        ...(successDetail !== undefined ? { detail: successDetail } : {}),
      });
      return { ok: true, value };
    } catch (error: unknown) {
      const message = onError(error);
      emit({
        type: 'phase:failure',
        phase,
        error: message,
        duration: performance.now() - started,
      });
      return { ok: false, message };
    }
  };

  emit({ type: 'run:start', contractFile });

  // ── 1. Load and validate the contract YAML ────────────────────────────────
  const loaded = await stage(
    'contract',
    [`Reading ${contractFile}`],
    () => loadYaml<unknown>(contractFile),
    (error) => `Error loading contract file: ${messageOf(error)}`,
    () => ['Contract file loaded']
  );
  if (!loaded.ok) return fail('contract', loaded.message);

  const parsed = await stage(
    'contract-validation',
    ['Checking required fields and method'],
    () => {
      const result = ContractSchema.safeParse(loaded.value);
      if (!result.success) {
        throw new Error('Invalid contract configuration:\n' + z.prettifyError(result.error));
      }
      return result.data;
    },
    (error) => messageOf(error),
    () => ['Configuration valid']
  );
  if (!parsed.ok) return fail('contract-validation', parsed.message);

  const contract: Contract = parsed.value;

  note(`Loading contract: ${contractFile}`);
  note(`Endpoint: ${contract.method} ${contract.endpoint}`);

  emit({
    type: 'contract:loaded',
    contract: {
      contractFile,
      specFile: contract.spec,
      endpoint: contract.endpoint,
      method: contract.method,
      fixtureCount: Object.keys(contract.fixtures).length,
      hasBody: contract.body !== undefined,
    },
  });

  // ── 2. Load and resolve OpenAPI specification ─────────────────────────────
  const loadedSpec = await stage(
    'spec',
    [`Resolving $ref pointers in ${contract.spec}`],
    () => loadOpenAPISpec(contract.spec),
    (error) => `Error loading OpenAPI specification "${contract.spec}": ${messageOf(error)}`,
    () => ['Specification loaded and dereferenced']
  );
  if (!loadedSpec.ok) return fail('spec', loadedSpec.message);

  const spec = loadedSpec.value;
  note(`Loaded OpenAPI spec: ${contract.spec}`);

  // ── 3. Pre-check: path and method must exist in the spec ──────────────────
  const routeStarted = performance.now();
  emit({
    type: 'phase:start',
    phase: 'route',
    detail: [`${contract.method} ${contract.endpoint}`],
  });
  const route = validateRoute(spec, contract.endpoint, contract.method);
  if (!route.ok) {
    const routeMessage = `Error: ${route.message}`;
    emit({
      type: 'phase:failure',
      phase: 'route',
      error: route.message,
      duration: performance.now() - routeStarted,
    });
    return fail('route', routeMessage);
  }
  emit({
    type: 'phase:success',
    phase: 'route',
    duration: performance.now() - routeStarted,
    detail: ['Method and path documented in the specification'],
  });
  note('Route pre-check passed.');

  // ── 4. Authenticate with Salesforce (JWT Bearer flow) ─────────────────────
  const authenticated = await stage(
    'authentication',
    ['Establishing Salesforce JWT Bearer session', 'Waiting for Salesforce OAuth response'],
    async () => {
      const authOptions = loadAuthOptionsFromEnv();
      return getAuthCredentials(authOptions);
    },
    (error) => `Authentication failed: ${messageOf(error)}`,
    () => ['Access token acquired']
  );
  if (!authenticated.ok) return fail('authentication', authenticated.message);

  const { accessToken, instanceUrl } = authenticated.value;
  note('Authentication successful.');

  // ── 5. Fetch test fixtures via SOQL ───────────────────────────────────────
  const fixtureCount = Object.keys(contract.fixtures).length;
  const fixtures = await stage(
    'fixtures',
    [
      fixtureCount === 0
        ? 'No SOQL fixtures configured'
        : `Running ${fixtureCount} SOQL ${fixtureCount === 1 ? 'query' : 'queries'}`,
    ],
    async () => {
      const apiVersion = process.env['SF_API_VERSION'];
      if (!apiVersion) {
        throw new Error('Missing required environment variable: SF_API_VERSION');
      }
      return fetchFixtures(contract.fixtures, {
        accessToken,
        instanceUrl,
        apiVersion,
      });
    },
    (error) => {
      if (error instanceof NoTestDataError) return `No test data: ${error.message}`;
      if (
        error instanceof Error &&
        error.message.startsWith('Missing required environment variable:')
      ) {
        return error.message;
      }
      return `Error fetching test fixtures: ${messageOf(error)}`;
    },
    (value) => [`Resolved ${Object.keys(value).length} fixture(s)`]
  );
  if (!fixtures.ok) return fail('fixtures', fixtures.message);

  note(`Loaded ${Object.keys(fixtures.value).length} fixture(s).`);

  // ── 6 & 7. Substitute path and body variables ─────────────────────────────
  const pathVariableCount = (contract.endpoint.match(/\{[^{}]+\}/g) ?? []).length;
  const variables = await stage(
    'variables',
    ['Binding fixture values into the request'],
    () => {
      let filledEndpoint: string;
      try {
        filledEndpoint = fillPathVariables(contract.endpoint, fixtures.value);
      } catch (error: unknown) {
        throw new VariableSubstitutionError(
          `Error substituting path variables: ${messageOf(error)}`
        );
      }

      let resolvedBody: Record<string, unknown> | undefined;
      if (contract.body !== undefined) {
        try {
          resolvedBody = fillBodyVariables(contract.body, fixtures.value);
        } catch (error: unknown) {
          throw new VariableSubstitutionError(
            `Error substituting body variables: ${messageOf(error)}`
          );
        }
      }

      return { filledEndpoint, resolvedBody };
    },
    (error) =>
      error instanceof VariableSubstitutionError
        ? error.message
        : `Error substituting request variables: ${messageOf(error)}`,
    () => {
      const detail = [
        `${pathVariableCount} path ${pathVariableCount === 1 ? 'variable' : 'variables'} resolved`,
      ];
      if (contract.body !== undefined) detail.push('JSON request body prepared');
      return detail;
    }
  );
  if (!variables.ok) return fail('variables', variables.message);

  const { filledEndpoint, resolvedBody } = variables.value;

  note(`Calling: ${contract.method} ${filledEndpoint}`);
  if (resolvedBody !== undefined) {
    note('Request body:');
    note(JSON.stringify(resolvedBody, null, 2));
  }

  // ── 8. Call the Apex REST endpoint ────────────────────────────────────────
  const requestStarted = performance.now();
  emit({
    type: 'phase:start',
    phase: 'request',
    detail: [`${contract.method} ${filledEndpoint}`, 'Waiting for response...'],
  });

  let statusCode: number;
  let responseBody: string;
  let responseTime: number;
  try {
    const result = await callApexRest({
      instanceUrl,
      endpoint: filledEndpoint,
      method: contract.method,
      accessToken,
      ...(resolvedBody !== undefined ? { body: resolvedBody } : {}),
    });
    statusCode = result.statusCode;
    responseBody = result.body;
    responseTime = result.responseTime;
  } catch (error: unknown) {
    const requestError = `Request failed: ${messageOf(error)}`;
    emit({
      type: 'phase:failure',
      phase: 'request',
      error: requestError,
      duration: performance.now() - requestStarted,
    });
    return fail('request', requestError);
  }

  emit({ type: 'request:complete', statusCode, responseTime });
  emit({
    type: 'phase:success',
    phase: 'request',
    duration: performance.now() - requestStarted,
    detail: [`HTTP ${statusCode} in ${responseTime.toFixed(2)} ms`],
  });

  note(`Response: HTTP ${statusCode} in ${responseTime.toFixed(2)} ms`);
  if (responseBody.trim()) {
    try {
      note('Response body:');
      note(JSON.stringify(JSON.parse(responseBody), null, 2));
    } catch {
      note(`Response body:\n${responseBody}`);
    }
  } else {
    note('Response body: (empty)');
  }

  // ── 9. Validate response against OpenAPI schema ───────────────────────────
  const validationStarted = performance.now();
  emit({
    type: 'phase:start',
    phase: 'response-validation',
    detail: ['Checking the response against the status-code schema'],
  });

  const validationResult = validateResponse(
    spec,
    contract.endpoint,
    contract.method,
    statusCode,
    responseBody
  );

  const validationDuration = performance.now() - validationStarted;

  // Use nullish coalescing since ResponseValidationResult errors only exist when valid: false.
  // When valid is true, the type is { valid: true } with no errors property.
  // When valid is false, the type is { valid: false; contractFailure: boolean; errors: ValidationError[] }
  const hasErrors = 'errors' in validationResult;
  const errors: ValidationError[] = hasErrors ? (validationResult.errors ?? []) : [];

  // ── expectedStatus check ──────────────────────────────────────────────
  // If the contract specifies expectedStatus, enforce it.
  // - If not set: happy-path defaults to any 2xx; non-2xx is a contract failure.
  // - If set: the actual status must match exactly.
  if (contract.expectedStatus !== undefined) {
    if (statusCode !== contract.expectedStatus) {
      // Type guard: we're about to mark the validation as failed,
      // so TypeScript should narrow the type correctly.
      (validationResult as { valid: false; contractFailure: boolean }).valid = false;
      (validationResult as { valid: false; contractFailure: boolean }).contractFailure = true;
      errors.push({
        field: 'status',
        message: `Expected HTTP ${contract.expectedStatus}, got ${statusCode}`,
        rule: 'expectedStatus',
        expected: String(contract.expectedStatus),
        actual: String(statusCode),
      });
    }
  } else if (statusCode < 200 || statusCode >= 300) {
    // No expectedStatus set: non-2xx fails the contract (happy-path default)
    // Type guard: we're about to mark the validation as failed,
    // so TypeScript should narrow the type correctly.
    (validationResult as { valid: false; contractFailure: boolean }).valid = false;
    (validationResult as { valid: false; contractFailure: boolean }).contractFailure = true;
    errors.push({
      field: 'status',
      message: `Expected HTTP 200, got ${statusCode}`,
      rule: 'expectedStatus',
      expected: '2xx',
      actual: String(statusCode),
    });
  }

  const isValid = validationResult.valid;
  const errorCount = isValid ? 0 : errors.length;

  if (isValid) {
    emit({
      type: 'phase:success',
      phase: 'response-validation',
      duration: validationDuration,
      detail: ['Schema check passed'],
    });
  } else {
    const noun = errorCount === 1 ? 'violation' : 'violations';
    emit({
      type: 'phase:failure',
      phase: 'response-validation',
      error: `${errorCount} schema ${noun} found`,
      duration: validationDuration,
    });
  }

  emit({ type: 'validation:complete', passed: isValid, errorCount });

  // ── 10. Build and hand off the report ─────────────────────────────────────
  const report: ValidationReport = {
    spec_endpoint: contract.endpoint,
    endpoint_method: contract.method,
    response_code: statusCode,
    response_time: responseTime,
    isValid,
    errors: isValid ? [] : errors,
  };

  const reportStarted = performance.now();
  emit({ type: 'phase:start', phase: 'report', detail: ['Writing validation report'] });
  emit({
    type: 'phase:success',
    phase: 'report',
    duration: performance.now() - reportStarted,
    detail: ['Report ready'],
  });

  const isContractFailure = !validationResult.valid && validationResult.contractFailure;
  const exitCode = isValid
    ? ExitCode.SUCCESS
    : isContractFailure
      ? ExitCode.CONTRACT_FAILURE
      : ExitCode.TOOL_ERROR;

  return {
    kind: 'report',
    report,
    contractFailure: isContractFailure,
    exitCode,
    responseBody,
    ...(resolvedBody !== undefined ? { requestBody: resolvedBody } : {}),
  };
}
