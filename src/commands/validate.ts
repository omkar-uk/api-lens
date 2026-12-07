import { ExitCode } from '../constants.js';
import type { ValidationPhase } from '../config/types.js';
import { runWithPresenter } from '../pipeline/lifecycle.js';
import { createSafeReporter } from '../pipeline/reporter.js';
import { Pipeline } from '../pipeline/runner.js';
import { parseContract, provideContract } from '../pipeline/steps/contract.js';
import type { ResolvedContract } from '../contract/types.js';
import { authenticate, fetchSoqlFixtures } from '../pipeline/steps/salesforce.js';
import { checkRoute, loadSpec } from '../pipeline/steps/spec.js';
import type { ValidationReport } from '../report/index.js';
import type { ResponseEvaluation } from '../validation/evaluate.js';
import type { RunOutcome, ValidationEvent } from '../validation/events.js';
import { ConsolePresenter, type ValidationPresenter } from '../validation/presenter.js';
import {
  bindVariables,
  buildReport,
  callEndpoint,
  checkResponse,
  collectMetrics,
  prepareMetrics,
  type MetricsRuntime,
} from '../pipeline/steps/validate.js';
import type { RuntimeConfig } from '../config/resolve.js';
import { ConfigSchema } from '../config/schema.js';
import { redactFields } from '../report/sanitize.js';
import { createSfRunner, type SfRunner } from '../sfcli/runner.js';
import {
  assertSfCliUsable,
  resolveSessionPlan,
  type SessionPlan,
  type SfPreflight,
} from '../sfcli/session.js';
import type { SessionHolder } from '../contract/session.js';
import { SfMetricsCollector, type MetricsCollector } from '../sfcli/metrics.js';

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
  /** Injectable Salesforce CLI boundary used by metrics and sf-cli auth. */
  sfRunner?: SfRunner;
  sfPreflight?: SfPreflight;
  metricsCollector?: MetricsCollector;
  /** A contract that was already resolved elsewhere (generator, Salesforce). */
  resolved?: ResolvedContract;
  /** Precomputed tool error for this work item (for example case expansion). */
  failure?: { message: string; phase?: ValidationPhase | null };
  /** Run-scoped SOQL fixture cache keyed by (instanceUrl, apiVersion, soql, field). */
  fixtureCache?: Map<string, Promise<string>>;
  /**
   * Run-scoped Salesforce API session. When present, the login happens once for
   * all work items; when absent every call logs in on its own, as before.
   */
  sessionHolder?: SessionHolder;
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
  sessionPlan: SessionPlan;
  metricsRuntime: MetricsRuntime;
  /** Present when the contract came from the generator or Salesforce. */
  resolved?: ResolvedContract;
  /** Run-scoped SOQL fixture cache keyed by (instanceUrl, apiVersion, soql, field). */
  fixtureCache?: Map<string, Promise<string>>;
  sessionHolder?: SessionHolder;
}

const validatePipeline = Pipeline.create<ValidationPhase, ValidationEvent, ValidateInit>()
  .then(provideContract)
  .then(parseContract)
  .then(loadSpec)
  .then(checkRoute)
  .then(authenticate)
  .then(fetchSoqlFixtures)
  .then(prepareMetrics)
  .then(bindVariables)
  .then(callEndpoint)
  .then(collectMetrics)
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
        options.config ?? ConfigSchema.parse({ schemaVersion: 1 }),
        options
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
  config: RuntimeConfig,
  options: ValidateOptions
): Promise<RunOutcome> {
  const reporter = createSafeReporter<ValidationPhase, ValidationEvent>(presenter);
  reporter.emit({ type: 'run:start', contractFile });
  if (options.failure !== undefined) {
    reporter.diagnostic(options.failure.message);
    return {
      kind: 'error',
      phase: options.failure.phase ?? null,
      message: options.failure.message,
      exitCode: ExitCode.TOOL_ERROR,
    };
  }
  if (options.resolved?.skipped !== undefined) {
    return {
      kind: 'skipped',
      reason: options.resolved.skipped === true ? 'Skipped by contract' : options.resolved.skipped,
      exitCode: ExitCode.SUCCESS,
    };
  }
  const sfRunner = options.sfRunner ?? createSfRunner(config.metrics.sfCli.command);
  const sessionPlan =
    options.sessionHolder?.sessionPlan ??
    (await resolveSessionPlan(
      config,
      sfRunner,
      options.sfPreflight ?? (await assertSfCliUsable(config, sfRunner))
    ));
  const metricsRuntime: MetricsRuntime = {
    collector: options.metricsCollector ?? new SfMetricsCollector(sfRunner, config),
  };
  let result;
  try {
    result = await validatePipeline.run(
      {
        contractFile,
        apiVersion: config.org.apiVersion,
        config,
        sessionPlan,
        metricsRuntime,
        ...(options.resolved !== undefined ? { resolved: options.resolved } : {}),
        ...(options.fixtureCache !== undefined ? { fixtureCache: options.fixtureCache } : {}),
        ...(options.sessionHolder !== undefined ? { sessionHolder: options.sessionHolder } : {}),
      },
      reporter
    );
  } finally {
    if (metricsRuntime.context)
      await metricsRuntime.collector.cleanup(metricsRuntime.context).catch(() => undefined);
  }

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
  resolved?: ResolvedContract;
}): RunOutcome {
  const { evaluation } = context;
  const contractFailure = !evaluation.valid && evaluation.contractFailure;
  const exitCode = evaluation.valid
    ? ExitCode.SUCCESS
    : contractFailure
      ? ExitCode.CONTRACT_FAILURE
      : ExitCode.TOOL_ERROR;
  const resolved = context.resolved;
  // Salesforce rows are identified by their origin id; other named cases keep
  // the contract file + case name pair.
  const report: ValidationReport =
    resolved === undefined
      ? context.report
      : resolved.origin.kind === 'salesforce'
        ? { ...context.report, source: 'salesforce', origin: resolved.id }
        : resolved.caseName !== undefined
          ? {
              ...context.report,
              contract: resolved.origin.detail,
              case: resolved.caseName,
            }
          : context.report;

  return {
    kind: 'report',
    report,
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
