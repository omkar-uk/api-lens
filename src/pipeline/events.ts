/**
 * pipeline/events.ts
 *
 * Event shapes shared by every command pipeline (validate, generate, ...).
 *
 * The runner emits the three phase events. Steps may emit their own events
 * (for example `contract:loaded`) through the tools they are given. Each
 * command declares its full event union (see validation/events.ts) by
 * combining `PhaseEvent<ItsPhases>` with the extra events it needs.
 */

export interface PhaseStartEvent<P extends string> {
  type: 'phase:start';
  phase: P;
  detail?: string[];
}

export interface PhaseSuccessEvent<P extends string> {
  type: 'phase:success';
  phase: P;
  /** Milliseconds. Optional because not every consumer measures time. */
  duration?: number;
  detail?: string[];
}

export interface PhaseFailureEvent<P extends string> {
  type: 'phase:failure';
  phase: P;
  error: string;
  duration?: number;
  detail?: string[];
}

export type PhaseEvent<P extends string> =
  PhaseStartEvent<P> | PhaseSuccessEvent<P> | PhaseFailureEvent<P>;

/** Summary of the contract that a UI can display. Never contains secrets. */
export interface ContractSummary {
  contractFile: string;
  specFile: string;
  endpoint: string;
  method: string;
  fixtureCount: number;
  hasBody: boolean;
}

/** Emitted once the contract file has been read and validated. */
export interface ContractLoadedEvent {
  type: 'contract:loaded';
  contract: ContractSummary;
}
