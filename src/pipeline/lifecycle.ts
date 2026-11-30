/**
 * pipeline/lifecycle.ts
 *
 * The run lifecycle every command shares:
 *
 *   start presenter (fall back to a plain one if it fails)
 *     -> execute the command
 *     -> set the process exit code
 *     -> finish and dispose the presenter, never letting them change the result
 *
 * Commands supply the pieces that differ: what to execute and how to describe
 * an unexpected crash as an outcome.
 */

import { ExitCode } from '../constants.js';
import { messageOf } from './errors.js';

export interface RunnablePresenter<Start, Outcome> {
  /** Called once, before any work starts. */
  start(context: Start): void;
  /** Fatal message, printed outside the normal report. */
  diagnostic(message: string): void;
  /** Called exactly once with the final outcome. May await user interaction. */
  finish(outcome: Outcome): void | Promise<void>;
  /** Restore terminal state. Idempotent. */
  dispose(): void;
}

export interface LifecycleOptions<
  Start,
  Outcome extends { exitCode: number },
  Presenter extends RunnablePresenter<Start, Outcome>,
> {
  presenter: Presenter;
  /** Used when the preferred presenter fails to start. */
  fallback: () => Presenter;
  start: Start;
  execute: (presenter: Presenter) => Promise<Outcome>;
  /** Describes an unexpected exception thrown by `execute`. */
  crashed: (message: string) => Outcome;
}

export async function runWithPresenter<
  Start,
  Outcome extends { exitCode: number },
  Presenter extends RunnablePresenter<Start, Outcome>,
>(options: LifecycleOptions<Start, Outcome, Presenter>): Promise<Outcome> {
  let presenter = options.presenter;

  try {
    presenter.start(options.start);
  } catch {
    // A failed presentation layer must never prevent the run.
    presenter = options.fallback();
    presenter.start(options.start);
  }

  let outcome: Outcome;
  try {
    outcome = await options.execute(presenter);
  } catch (error: unknown) {
    const message = `Error: ${messageOf(error)}`;
    try {
      presenter.diagnostic(message);
    } catch {
      // Ignore presentation failures.
    }
    outcome = options.crashed(message);
  }

  if (outcome.exitCode !== ExitCode.SUCCESS) {
    process.exitCode = outcome.exitCode;
  }

  try {
    await presenter.finish(outcome);
  } catch {
    // Rendering failures must not change the result.
  } finally {
    try {
      presenter.dispose();
    } catch {
      // Nothing else can be restored.
    }
  }

  return outcome;
}
