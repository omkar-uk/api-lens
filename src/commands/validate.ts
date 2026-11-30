import { ExitCode } from '../constants.js';
import type { ValidationPhase } from '../config/types.js';
import { runWithPresenter } from '../pipeline/lifecycle.js';
import { createSafeReporter } from '../pipeline/reporter.js';
import { Pipeline } from '../pipeline/runner.js';
import { loadContract, parseContract } from '../pipeline/steps/contract.js';
import { authenticate, fetchSoqlFixtures } from '../pipeline/steps/salesforce.js';
import { checkRoute, loadSpec } from '../pipeline/steps/spec.js';
import type { ValidationReport } from '../report/index.js';
import type { ResponseEvaluation } from '../validation/evaluate.js';
import type { RunOutcome, ValidationEvent } from '../validation/events.js';
import { ConsolePresenter, type ValidationPresenter } from '../validation/presenter.js';
import { bindVariables, buildReport, callEndpoint, checkResponse } from './validate-steps.js';
import type { RuntimeConfig } from '../config/resolve.js';
import { ConfigSchema } from '../config/schema.js';
import { redactFields } from '../report/sanitize.js';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface ValidateOptions {
  config?: RuntimeConfig;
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
// Pipeline definition
//
// The order below is the order of execution. `.then()` only compiles when the
// steps before it have produced everything the step needs.
// ---------------------------------------------------------------------------

/** What the command hands the pipeline before the first step runs. */
interface ValidateInit {
  contractFile: string;
  config: RuntimeConfig;
  /** Salesforce REST API version, for example "61.0". */
  apiVersion: string | undefined;
}

const validatePipeline = Pipeline.create<ValidationPhase, ValidationEvent, ValidateInit>()
  .then(loadContract)
  .then(parseContract)
  .then(loadSpec)
  .then(checkRoute)
  .then(authenticate)
  .then(fetchSoqlFixtures)
  .then(bindVariables)
  .then(callEndpoint)
  .then(checkResponse)
  .then(buildReport);

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

/**
 * Validates one contract file against its OpenAPI specification.
 */
export async function validateCommand(
  contractFile: string,
  options: ValidateOptions
): Promise<RunOutcome> {
  return runWithPresenter({
    presenter: options.presenter ?? new ConsolePresenter(options),
    fallback: () => new ConsolePresenter(options),
    start: { contractFile },
    execute: (presenter) =>
      executeValidation(
        contractFile,
        presenter,
        options.config ?? ConfigSchema.parse({ schemaVersion: 1 })
      ),
    crashed: (message): RunOutcome => ({
      kind: 'error',
      phase: null,
      message,
      exitCode: ExitCode.TOOL_ERROR,
    }),
  });
}

async function executeValidation(
  contractFile: string,
  presenter: ValidationPresenter,
  config: RuntimeConfig
): Promise<RunOutcome> {
  const reporter = createSafeReporter<ValidationPhase, ValidationEvent>(presenter);
  reporter.emit({ type: 'run:start', contractFile });

  const result = await validatePipeline.run(
    { contractFile, apiVersion: config.org.apiVersion, config },
    reporter
  );

  if (!result.ok) {
    if ('skipped' in result)
      return { kind: 'skipped', reason: result.reason, exitCode: ExitCode.SUCCESS };
    return {
      kind: 'error',
      phase: result.phase,
      message: result.message,
      exitCode: ExitCode.TOOL_ERROR,
    };
  }

  return toOutcome(result.context);
}

/** Turns a finished run into the outcome and exit code. */
function toOutcome(context: {
  report: ValidationReport;
  evaluation: ResponseEvaluation;
  responseBody: string;
  resolvedBody: Record<string, unknown> | undefined;
  config: RuntimeConfig;
}): RunOutcome {
  const { evaluation } = context;
  const contractFailure = !evaluation.valid && evaluation.contractFailure;
  const exitCode = evaluation.valid
    ? ExitCode.SUCCESS
    : contractFailure
      ? ExitCode.CONTRACT_FAILURE
      : ExitCode.TOOL_ERROR;

  return {
    kind: 'report',
    report: context.report,
    contractFailure,
    exitCode,
    responseBody: redactResponse(context.responseBody, context.config.safety.redact),
    ...(context.resolvedBody !== undefined
      ? {
          requestBody: redactFields(context.resolvedBody, context.config.safety.redact) as Record<
            string,
            unknown
          >,
        }
      : {}),
  };
}

function redactResponse(body: string, keys: readonly string[]): string {
  try {
    return JSON.stringify(redactFields(JSON.parse(body) as unknown, keys));
  } catch {
    return body;
  }
}
