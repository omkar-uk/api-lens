import { describe, expect, it } from 'vitest';
import {
  advanceUiFrame,
  applyValidationEvent,
  completeUiState,
  focusedPhase,
  getPhase,
  initialUiState,
  toggleHelp,
} from '../src/tui/state.js';
import { PIPELINE_PHASES } from '../src/validation/events.js';

describe('initialUiState', () => {
  it('starts every pipeline phase as pending', () => {
    const state = initialUiState();
    expect(state.status).toBe('idle');
    expect(state.phases).toHaveLength(PIPELINE_PHASES.length);
    expect(state.phases.every((phase) => phase.status === 'pending')).toBe(true);
  });
});

describe('validation event reducer', () => {
  it('moves a phase from pending to running', () => {
    const state = applyValidationEvent(initialUiState(), {
      type: 'phase:start',
      phase: 'authentication',
      detail: ['Waiting for OAuth response'],
    });
    expect(getPhase(state, 'authentication')?.status).toBe('running');
    expect(getPhase(state, 'authentication')?.detail).toEqual(['Waiting for OAuth response']);
    expect(state.activePhase).toBe('authentication');
    expect(state.status).toBe('running');
  });

  it('moves a running phase to success with its actual duration', () => {
    let state = applyValidationEvent(initialUiState(), {
      type: 'phase:start',
      phase: 'fixtures',
    });
    state = applyValidationEvent(state, {
      type: 'phase:success',
      phase: 'fixtures',
      duration: 180,
      detail: ['Resolved 1 fixture(s)'],
    });
    expect(getPhase(state, 'fixtures')?.status).toBe('success');
    expect(getPhase(state, 'fixtures')?.duration).toBe(180);
    expect(getPhase(state, 'fixtures')?.detail).toEqual(['Resolved 1 fixture(s)']);
    expect(state.activePhase).toBeUndefined();
  });

  it('moves a running phase to failure and keeps the error', () => {
    let state = applyValidationEvent(initialUiState(), {
      type: 'phase:start',
      phase: 'request',
    });
    state = applyValidationEvent(state, {
      type: 'phase:failure',
      phase: 'request',
      error: 'Network error',
      duration: 42,
    });
    expect(getPhase(state, 'request')?.status).toBe('failure');
    expect(getPhase(state, 'request')?.error).toBe('Network error');
    expect(getPhase(state, 'request')?.duration).toBe(42);
  });

  it('records request, validation and contract summaries', () => {
    let state = applyValidationEvent(initialUiState(), {
      type: 'run:start',
      contractFile: 'c.yaml',
    });
    state = applyValidationEvent(state, {
      type: 'contract:loaded',
      contract: {
        contractFile: 'c.yaml',
        specFile: 'api.yaml',
        endpoint: '/services/apexrest/contacts',
        method: 'POST',
        fixtureCount: 2,
        hasBody: true,
      },
    });
    state = applyValidationEvent(state, {
      type: 'request:complete',
      statusCode: 200,
      responseTime: 142,
    });
    state = applyValidationEvent(state, {
      type: 'validation:complete',
      passed: false,
      errorCount: 3,
    });

    expect(state.contractFile).toBe('c.yaml');
    expect(state.contract?.fixtureCount).toBe(2);
    expect(state.request).toEqual({ statusCode: 200, responseTime: 142 });
    expect(state.validation).toEqual({ passed: false, errorCount: 3 });
  });

  it('leaves the previous active phase when a different phase succeeds', () => {
    let state = applyValidationEvent(initialUiState(), {
      type: 'phase:start',
      phase: 'authentication',
    });
    state = applyValidationEvent(state, {
      type: 'phase:success',
      phase: 'contract',
      duration: 3,
    });
    expect(state.activePhase).toBe('authentication');
  });

  it('marks a skipped phase', () => {
    const state = applyValidationEvent(initialUiState(), { type: 'phase:skip', phase: 'fixtures' });
    expect(getPhase(state, 'fixtures')?.status).toBe('skipped');
  });
});

describe('final state', () => {
  it('marks unrun phases skipped after a tool error', () => {
    let state = applyValidationEvent(initialUiState(), {
      type: 'phase:start',
      phase: 'authentication',
    });
    state = applyValidationEvent(state, {
      type: 'phase:failure',
      phase: 'authentication',
      error: 'Auth failed',
    });
    const final = completeUiState(state, {
      kind: 'error',
      phase: 'authentication',
      message: 'Auth failed',
      exitCode: 2,
    });
    expect(final.status).toBe('completed');
    expect(final.activePhase).toBeUndefined();
    expect(getPhase(final, 'fixtures')?.status).toBe('skipped');
    expect(getPhase(final, 'authentication')?.status).toBe('failure');
  });

  it('keeps completed phases after a successful report', () => {
    const state = completeUiState(initialUiState(), {
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: {
        spec_endpoint: '/x',
        endpoint_method: 'GET',
        response_code: 200,
        response_time: 1,
        isValid: true,
        errors: [],
        warnings: [],
      },
    });
    expect(state.status).toBe('completed');
    expect(state.phases.every((phase) => phase.status === 'success')).toBe(true);
  });
});

describe('focus and animation helpers', () => {
  it('focuses the running phase, otherwise the most recent completed phase', () => {
    let state = applyValidationEvent(initialUiState(), {
      type: 'phase:start',
      phase: 'contract',
    });
    expect(focusedPhase(state)?.id).toBe('contract');
    state = applyValidationEvent(state, {
      type: 'phase:success',
      phase: 'contract',
      duration: 2,
    });
    expect(focusedPhase(state)?.id).toBe('contract');
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'spec' });
    expect(focusedPhase(state)?.id).toBe('spec');
  });

  it('advances the spinner and caps the startup reveal at frame 2', () => {
    let state = initialUiState();
    state = advanceUiFrame(state);
    state = advanceUiFrame(state);
    state = advanceUiFrame(state);
    expect(state.spinFrame).toBe(3);
    expect(state.startupFrame).toBe(2);
  });

  it('toggles help', () => {
    const state = toggleHelp(initialUiState());
    expect(state.helpOpen).toBe(true);
    expect(toggleHelp(state).helpOpen).toBe(false);
  });
});
