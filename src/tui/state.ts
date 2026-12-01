/**
 * tui/state.ts
 *
 * Pure UI state and reducer. This module has no streams, timers or terminal
 * access, which makes every transition testable without a TTY.
 */

import { PIPELINE_PHASES } from '../validation/events.js';
import type {
  ContractSummary,
  RunOutcome,
  ValidationEvent,
  ValidationPhase,
} from '../validation/events.js';
import type { PhaseVisualState } from './theme.js';

export interface PhaseState {
  id: ValidationPhase;
  label: string;
  heading: string;
  status: PhaseVisualState;
  duration?: number | undefined;
  detail?: string[] | undefined;
  error?: string | undefined;
}

export interface RequestSummary {
  statusCode: number;
  responseTime: number;
}

export interface ValidationSummary {
  passed: boolean;
  errorCount: number;
}

export interface MetricsSummary {
  status: 'collected' | 'unavailable';
  reason?: string;
  cpuTimeMs?: number;
  soqlQueries?: number;
  dmlStatements?: number;
  heapBytes?: number;
}

export type RunStatus = 'idle' | 'running' | 'completed';

export interface UiState {
  status: RunStatus;
  contractFile?: string | undefined;
  contract?: ContractSummary | undefined;
  phases: PhaseState[];
  activePhase?: ValidationPhase | undefined;
  request?: RequestSummary | undefined;
  validation?: ValidationSummary | undefined;
  metrics?: MetricsSummary | undefined;
  outcome?: RunOutcome | undefined;
  /** Startup reveal progress: 0 is the first frame, 2 is fully revealed. */
  startupFrame: number;
  /** Current spinner frame; advanced by the animation clock. */
  spinFrame: number;
  helpOpen: boolean;
}

export function initialUiState(): UiState {
  return {
    status: 'idle',
    phases: PIPELINE_PHASES.map((phase) => ({
      id: phase.id,
      label: phase.label,
      heading: phase.heading,
      status: 'pending',
    })),
    startupFrame: 0,
    spinFrame: 0,
    helpOpen: false,
  };
}

function updatePhase(
  state: UiState,
  phaseId: ValidationPhase,
  update: (phase: PhaseState) => PhaseState
): PhaseState[] {
  return state.phases.map((phase) => (phase.id === phaseId ? update(phase) : phase));
}

/** Apply one engine event. Unknown events are ignored defensively. */
export function applyValidationEvent(state: UiState, event: ValidationEvent): UiState {
  switch (event.type) {
    case 'run:start':
      return {
        ...state,
        status: 'running',
        contractFile: event.contractFile,
      };

    case 'contract:loaded':
      return {
        ...state,
        contract: event.contract,
      };

    case 'phase:start':
      return {
        ...state,
        status: state.status === 'completed' ? state.status : 'running',
        activePhase: event.phase,
        phases: updatePhase(state, event.phase, (phase) => ({
          ...phase,
          status: 'running',
          ...(event.detail !== undefined ? { detail: event.detail } : {}),
          error: undefined,
        })),
      };

    case 'phase:success':
      return {
        ...state,
        activePhase: state.activePhase === event.phase ? undefined : state.activePhase,
        phases: updatePhase(state, event.phase, (phase) => ({
          ...phase,
          status: 'success',
          ...(event.duration !== undefined ? { duration: event.duration } : {}),
          ...(event.detail !== undefined ? { detail: event.detail } : {}),
        })),
      };

    case 'phase:failure':
      return {
        ...state,
        activePhase: state.activePhase === event.phase ? undefined : state.activePhase,
        phases: updatePhase(state, event.phase, (phase) => ({
          ...phase,
          status: 'failure',
          ...(event.duration !== undefined ? { duration: event.duration } : {}),
          ...(event.detail !== undefined ? { detail: event.detail } : {}),
          error: event.error,
        })),
      };

    case 'phase:skip':
      return {
        ...state,
        phases: updatePhase(state, event.phase, (phase) => ({
          ...phase,
          status: 'skipped',
        })),
      };

    case 'request:complete':
      return {
        ...state,
        request: {
          statusCode: event.statusCode,
          responseTime: event.responseTime,
        },
      };

    case 'validation:complete':
      return {
        ...state,
        validation: {
          passed: event.passed,
          errorCount: event.errorCount,
        },
      };

    case 'metrics:complete':
      return {
        ...state,
        metrics: {
          status: event.status,
          ...(event.reason !== undefined ? { reason: event.reason } : {}),
          ...(event.cpuTimeMs !== undefined ? { cpuTimeMs: event.cpuTimeMs } : {}),
          ...(event.soqlQueries !== undefined ? { soqlQueries: event.soqlQueries } : {}),
          ...(event.dmlStatements !== undefined ? { dmlStatements: event.dmlStatements } : {}),
          ...(event.heapBytes !== undefined ? { heapBytes: event.heapBytes } : {}),
        },
      };

    default:
      return state;
  }
}

/**
 * Freeze the pipeline for the final frame. Phases that never ran (because an
 * earlier step aborted) become "skipped" rather than looking stuck.
 */
export function completeUiState(state: UiState, outcome: RunOutcome): UiState {
  const phases = state.phases.map((phase) => {
    if (phase.status !== 'pending' && phase.status !== 'running') return phase;
    return {
      ...phase,
      status: outcome.kind === 'error' ? ('skipped' as const) : ('success' as const),
    };
  });

  return {
    ...state,
    status: 'completed',
    activePhase: undefined,
    outcome,
    phases,
  };
}

/** Advance the spinner and the subtle startup reveal. */
export function advanceUiFrame(state: UiState): UiState {
  return {
    ...state,
    spinFrame: state.spinFrame + 1,
    startupFrame: state.startupFrame < 2 ? state.startupFrame + 1 : state.startupFrame,
  };
}

export function toggleHelp(state: UiState): UiState {
  return { ...state, helpOpen: !state.helpOpen };
}

export function getPhase(state: UiState, phaseId: ValidationPhase): PhaseState | undefined {
  return state.phases.find((phase) => phase.id === phaseId);
}

/**
 * The phase whose detail should be shown under the pipeline: the running phase
 * if any, otherwise the most recently completed phase.
 */
export function focusedPhase(state: UiState): PhaseState | undefined {
  if (state.activePhase) {
    const active = getPhase(state, state.activePhase);
    if (active) return active;
  }
  for (let index = state.phases.length - 1; index >= 0; index -= 1) {
    const phase = state.phases[index];
    if (phase && phase.status !== 'pending' && phase.status !== 'skipped') return phase;
  }
  return undefined;
}
