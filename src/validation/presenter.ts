/**
 * validation/presenter.ts
 *
 * The boundary between the validation engine and every output mode.
 *
 * The engine calls only these methods. `ConsolePresenter` reproduces the
 * original command output exactly; `TuiPresenter` (src/tui) renders the
 * interactive interface. Neither may perform business operations.
 */

import { printReport } from '../report/index.js';
import { safeDiagnostic } from '../report/sanitize.js';
import type { ValidationEvent } from './events.js';
import type { RunOutcome } from './events.js';

export interface PresentationOptions {
  json?: boolean;
  verbose?: boolean;
  /** Use portable ASCII markers in plain output. */
  ascii?: boolean;
}

export interface RunContext {
  contractFile: string;
}

export interface ValidationPresenter {
  /** Called once, before any validation work starts. */
  start(context: RunContext): void;
  /** Called for every pipeline lifecycle event. Must never throw. */
  emit(event: ValidationEvent): void;
  /** Repeated log detail (used by console verbose output). */
  note(message: string): void;
  /** Fatal message, printed outside the normal report. */
  diagnostic(message: string): void;
  /** Called exactly once with the final outcome. May await user interaction. */
  finish(outcome: RunOutcome): void | Promise<void>;
  /** Restore terminal state. Idempotent and synchronous where possible. */
  dispose(): void;
}

/**
 * Non-interactive presenter. Preserves the existing CLI output:
 * - verbose progress via `console.log`
 * - failures via `console.error`
 * - final report via `printReport`
 *
 * In JSON mode, verbose notes go to stderr so stdout contains only JSON.
 */
export class ConsolePresenter implements ValidationPresenter {
  constructor(private readonly options: PresentationOptions = {}) {}

  start(): void {
    // Nothing to initialise.
  }

  emit(): void {
    // Plain output is written eagerly by note()/diagnostic() instead.
  }

  note(message: string): void {
    if (!this.options.verbose) return;
    if (this.options.json) {
      console.error(safeDiagnostic(message));
    } else {
      console.log(safeDiagnostic(message));
    }
  }

  diagnostic(message: string): void {
    console.error(safeDiagnostic(message));
  }

  finish(outcome: RunOutcome): void {
    if (outcome.kind === 'report') {
      printReport(outcome.report, this.options);
    } else if (outcome.kind === 'skipped') {
      console.log(`SKIPPED: ${outcome.reason}`);
    }
  }

  dispose(): void {
    // Nothing to restore.
  }
}
