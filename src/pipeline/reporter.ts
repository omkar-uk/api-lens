/**
 * pipeline/reporter.ts
 *
 * The only surface a pipeline uses to talk to the outside world.
 *
 * A presenter (console, TUI, ...) can be passed straight in as the sink.
 * `createSafeReporter` wraps it so that a failing presentation layer can
 * never abort a run. This is the single place where that rule lives.
 */

import type { PhaseEvent } from './events.js';

export interface PipelineReporter<P extends string, E> {
  /** Lifecycle events: the runner's phase events plus any step events. */
  emit(event: E | PhaseEvent<P>): void;
  /** Verbose, repeated detail. */
  note(message: string): void;
  /** Fatal message, shown outside the normal report. */
  diagnostic(message: string): void;
}

export function createSafeReporter<P extends string, E>(
  sink: PipelineReporter<P, E>
): PipelineReporter<P, E> {
  const guard = (action: () => void): void => {
    try {
      action();
    } catch {
      // Presentation must never abort the run.
    }
  };

  return {
    emit: (event) => guard(() => sink.emit(event)),
    note: (message) => guard(() => sink.note(message)),
    diagnostic: (message) => guard(() => sink.diagnostic(message)),
  };
}
