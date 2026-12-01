/**
 * validation/events.ts
 *
 * Typed lifecycle events emitted by the validation engine.
 *
 * The engine knows nothing about terminals. It emits these events to a
 * `ValidationPresenter` (see ./presenter.ts). The console presenter ignores
 * most of them; the TUI presenter turns them into rendered frames.
 *
 * Keeping this model in the validation layer (rather than in `tui/`) means the
 * TUI is only one possible consumer. A future reporter (HTML, JUnit, Slack)
 * can subscribe to the same events without touching business logic.
 */

import type { ValidationReport } from '../report/index.js';
import type { ValidationPhase } from '../config/types.js';
import type { ContractLoadedEvent, PhaseEvent } from '../pipeline/events.js';

export type { ContractSummary } from '../pipeline/events.js';
export type { ValidationPhase } from '../config/types.js';

/**
 * Stable identifiers for each step of the pipeline.
 *
 * These are ordered in `PIPELINE_PHASES`; the order matches the real execution
 * order in `commands/validate.ts`.
 */

export interface PhaseDefinition {
  readonly id: ValidationPhase;
  readonly label: string;
  /** Short uppercase heading used above live detail lines. */
  readonly heading: string;
}

export const PIPELINE_PHASES: readonly PhaseDefinition[] = [
  { id: 'contract', label: 'Load contract configuration', heading: 'CONTRACT' },
  { id: 'contract-validation', label: 'Validate contract configuration', heading: 'CONTRACT' },
  { id: 'spec', label: 'Load OpenAPI specification', heading: 'OPENAPI' },
  { id: 'route', label: 'Verify endpoint and HTTP method', heading: 'ROUTE' },
  { id: 'authentication', label: 'Salesforce authentication', heading: 'AUTHENTICATION' },
  { id: 'fixtures', label: 'Fetch SOQL fixtures', heading: 'FIXTURE RETRIEVAL' },
  { id: 'prepare-metrics', label: 'Prepare Salesforce metrics', heading: 'METRICS PREPARATION' },
  { id: 'variables', label: 'Resolve request variables', heading: 'REQUEST PREPARATION' },
  { id: 'request', label: 'Execute Apex REST request', heading: 'APEX REST REQUEST' },
  { id: 'collect-metrics', label: 'Collect Salesforce metrics', heading: 'METRICS COLLECTION' },
  { id: 'response-validation', label: 'Validate response schema', heading: 'RESPONSE VALIDATION' },
  { id: 'report', label: 'Generate report', heading: 'REPORT' },
] as const;

export const PHASE_BY_ID: Readonly<Record<ValidationPhase, PhaseDefinition>> = Object.fromEntries(
  PIPELINE_PHASES.map((phase) => [phase.id, phase])
) as Record<ValidationPhase, PhaseDefinition>;

export type ValidationEvent =
  | {
      type: 'run:start';
      contractFile: string;
    }
  | ContractLoadedEvent
  | PhaseEvent<ValidationPhase>
  | {
      type: 'phase:skip';
      phase: ValidationPhase;
    }
  | {
      type: 'request:complete';
      statusCode: number;
      responseTime: number;
    }
  | {
      type: 'validation:complete';
      passed: boolean;
      errorCount: number;
    }
  | {
      type: 'metrics:complete';
      status: 'collected' | 'unavailable';
      reason?: string;
      cpuTimeMs?: number;
      soqlQueries?: number;
      dmlStatements?: number;
      heapBytes?: number;
    };

export type ValidationEventType = ValidationEvent['type'];

/** Receives every lifecycle event. Implementations must never throw. */
export type ValidationEventSink = (event: ValidationEvent) => void;

/**
 * Terminal outcome of a run, handed to the presenter exactly once.
 *
 * `exitCode` mirrors the process exit code that the command will set. The TUI
 * uses it to distinguish a contract violation (1) from a tool error (2).
 */
export type RunOutcome =
  | { kind: 'skipped'; reason: string; exitCode: number }
  | {
      kind: 'report';
      report: ValidationReport;
      contractFailure: boolean;
      exitCode: number;
      responseBody?: string;
      requestBody?: Record<string, unknown>;
    }
  | {
      kind: 'error';
      phase: ValidationPhase | null;
      message: string;
      exitCode: number;
    };

/** Human-readable label for a phase. */
export function phaseLabel(phase: ValidationPhase): string {
  return PHASE_BY_ID[phase].label;
}
