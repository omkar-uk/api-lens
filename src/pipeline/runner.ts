/**
 * pipeline/runner.ts
 *
 * A small, command-agnostic pipeline runner.
 *
 * A pipeline is an ordered list of steps. Each step reads what earlier steps
 * produced (its `input`) and returns the values it adds (its `output`). The
 * runner owns everything that is the same for every step:
 *
 *   - emitting `phase:start`, then `phase:success` or `phase:failure`
 *   - timing
 *   - turning a thrown error into a failure message
 *   - stopping at the first failed step
 *
 * The builder is typed: `.then(step)` only compiles when everything the step
 * needs has already been produced by earlier steps.
 */

import type { PhaseEvent } from './events.js';
import type { PipelineReporter } from './reporter.js';

/** What a step may use while it runs. */
export interface StepTools<E> {
  emit: (event: E) => void;
  note: (message: string) => void;
}

export interface Step<P extends string, E, In extends object, Out extends object> {
  readonly phase: P;
  /** Lines shown while the step is running. */
  readonly detail?: (input: In) => string[] | undefined;
  /** The work. Throw to fail the step. Return the values this step adds. */
  readonly run: (input: In, tools: StepTools<E>) => Out | Promise<Out>;
  /** Lines shown when the step succeeds. */
  readonly success?: (output: Out, input: In) => string[] | undefined;
  /**
   * The step finished, but its phase should be reported as failed without
   * stopping the pipeline (for example, a response that violates the schema).
   * Return the failure message, or undefined when the step passed.
   */
  readonly softFailure?: (output: Out, input: In) => string | undefined;
  /** Message for a thrown error. Used for the failure event. */
  readonly failure: (error: unknown, input: In) => string;
  /** Message handed back to the caller when the step fails. Defaults to `failure`. */
  readonly outcomeMessage?: (message: string) => string;
  /** Runs after the step's final phase event. Use it for notes and extra events. */
  readonly afterRun?: (output: Out, input: In, tools: StepTools<E>) => void;
}

export type PipelineResult<P extends string, Ctx> =
  | { ok: true; context: Ctx }
  | { ok: false; phase: P; message: string }
  | { ok: false; skipped: true; reason: string };

export class SkipPipelineError extends Error {
  constructor(
    readonly reason: string,
    /** Continue with following phases when this is a conditional step skip. */
    readonly continuePipeline = false
  ) {
    super(reason);
  }
}

/** Internal, type-erased view of a step. The builder guarantees it is safe. */
interface ErasedStep<P extends string, E> {
  readonly phase: P;
  readonly detail?: (input: object) => string[] | undefined;
  readonly run: (input: object, tools: StepTools<E>) => object | Promise<object>;
  readonly success?: (output: object, input: object) => string[] | undefined;
  readonly softFailure?: (output: object, input: object) => string | undefined;
  readonly failure: (error: unknown, input: object) => string;
  readonly outcomeMessage?: (message: string) => string;
  readonly afterRun?: (output: object, input: object, tools: StepTools<E>) => void;
}

export class Pipeline<P extends string, E, Init extends object, Ctx extends object = Init> {
  private constructor(private readonly steps: readonly ErasedStep<P, E>[]) {}

  /** Start an empty pipeline. `Init` is what the caller passes to `run`. */
  static create<P extends string, E, Init extends object>(): Pipeline<P, E, Init, Init> {
    return new Pipeline<P, E, Init, Init>([]);
  }

  /** Append a step. Compiles only if `Ctx` already holds everything the step needs. */
  then<Out extends object>(step: Step<P, E, Ctx, Out>): Pipeline<P, E, Init, Ctx & Out> {
    return new Pipeline<P, E, Init, Ctx & Out>([
      ...this.steps,
      step as unknown as ErasedStep<P, E>,
    ]);
  }

  async run(initial: Init, reporter: PipelineReporter<P, E>): Promise<PipelineResult<P, Ctx>> {
    const tools: StepTools<E> = {
      emit: (event) => reporter.emit(event),
      note: (message) => reporter.note(message),
    };

    let context: object = initial;

    for (const step of this.steps) {
      const started = performance.now();
      const startDetail = step.detail?.(context);
      reporter.emit({
        type: 'phase:start',
        phase: step.phase,
        ...(startDetail !== undefined ? { detail: startDetail } : {}),
      } satisfies PhaseEvent<P>);

      let output: object;
      let successDetail: string[] | undefined;
      let softFailure: string | undefined;
      try {
        output = await step.run(context, tools);
        softFailure = step.softFailure?.(output, context);
        if (softFailure === undefined) successDetail = step.success?.(output, context);
      } catch (error: unknown) {
        if (error instanceof SkipPipelineError) {
          reporter.emit({ type: 'phase:skip', phase: step.phase } as E);
          if (!error.continuePipeline) return { ok: false, skipped: true, reason: error.reason };
          continue;
        }
        const message = step.failure(error, context);
        reporter.emit({
          type: 'phase:failure',
          phase: step.phase,
          error: message,
          duration: performance.now() - started,
        } satisfies PhaseEvent<P>);
        const outcomeMessage = step.outcomeMessage?.(message) ?? message;
        reporter.diagnostic(outcomeMessage);
        return { ok: false, phase: step.phase, message: outcomeMessage };
      }

      const duration = performance.now() - started;
      if (softFailure !== undefined) {
        reporter.emit({
          type: 'phase:failure',
          phase: step.phase,
          error: softFailure,
          duration,
        } satisfies PhaseEvent<P>);
      } else {
        reporter.emit({
          type: 'phase:success',
          phase: step.phase,
          duration,
          ...(successDetail !== undefined ? { detail: successDetail } : {}),
        } satisfies PhaseEvent<P>);
      }

      const previous = context;
      context = { ...context, ...output };
      step.afterRun?.(output, previous, tools);
    }

    return { ok: true, context: context as Ctx };
  }
}
