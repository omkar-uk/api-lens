import { describe, expect, it } from 'vitest';
import { renderContractInfo } from '../src/tui/components/contract-info.js';
import { renderExecutionList } from '../src/tui/components/execution-list.js';
import { renderHeader } from '../src/tui/components/header.js';
import { renderProgress } from '../src/tui/components/progress.js';
import { renderStatus } from '../src/tui/components/status.js';
import { renderValidationErrors } from '../src/tui/components/error-list.js';
import { renderResultPanel, renderInspectHint } from '../src/tui/components/result-panel.js';
import type { ViewContext } from '../src/tui/layout.js';
import { applyValidationEvent, initialUiState, type UiState } from '../src/tui/state.js';
import { ASCII_SYMBOLS, UNICODE_SYMBOLS, createTheme } from '../src/tui/theme.js';
import { stripAnsi, visibleWidth } from '../src/tui/text.js';
import type { ValidationError } from '../src/report/index.js';
import type { RunOutcome } from '../src/validation/events.js';

function context(overrides: Partial<ViewContext> = {}): ViewContext {
  return {
    width: 100,
    height: 30,
    theme: createTheme(2, UNICODE_SYMBOLS),
    compact: false,
    verbose: false,
    animated: false,
    ...overrides,
  };
}

function expectFits(lines: string[], width: number): void {
  for (const line of lines) {
    expect(visibleWidth(line), stripAnsi(line)).toBeLessThanOrEqual(width);
  }
}

const CONTRACT = {
  contractFile: 'contacts.v1.contract.yaml',
  specFile: 'src/salesforce/contacts/contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
  fixtureCount: 1,
  hasBody: true,
};

function loadedState(): UiState {
  let state = applyValidationEvent(initialUiState(), {
    type: 'run:start',
    contractFile: 'contacts.v1.contract.yaml',
  });
  state = applyValidationEvent(state, { type: 'contract:loaded', contract: CONTRACT });
  return state;
}

describe('header', () => {
  it('renders identity, description and a keyboard hint', () => {
    const state = { ...initialUiState(), startupFrame: 2 };
    const lines = renderHeader(state, context());
    const text = stripAnsi(lines.join('\n'));
    expect(text).toContain('api-lens');
    expect(text).toContain('Salesforce Apex REST Contract Validation');
    expect(text).toContain('[?] Help');
  });

  it('uses a compact header on narrow terminals', () => {
    const state = { ...initialUiState(), startupFrame: 2 };
    const lines = renderHeader(state, context({ width: 40, compact: true }));
    expect(lines).toHaveLength(2);
    expectFits(lines, 40);
  });
});

describe('contract information', () => {
  it('renders specification, contract, endpoint and fixtures', () => {
    const lines = renderContractInfo(loadedState(), context());
    const text = stripAnsi(lines.join('\n'));
    expect(text).toContain('CONTRACT');
    expect(text).toContain('Specification');
    expect(text).toContain('contacts.v1.api.yaml');
    expect(text).toContain('POST');
    expect(text).toContain('/services/apexrest/contacts');
    expect(text).toContain('1 SOQL query');
  });

  it('truncates a long endpoint without breaking the layout', () => {
    const state: UiState = {
      ...loadedState(),
      contract: {
        ...CONTRACT,
        endpoint: '/services/apexrest/organisations/accounts/contacts/very-long-tail',
      },
    };
    const lines = renderContractInfo(state, context({ width: 40, compact: true }));
    expectFits(lines, 40);
    expect(stripAnsi(lines.join('\n'))).not.toContain('very-long-tail');
  });

  it('shows the contract file before the contract is parsed', () => {
    const state = applyValidationEvent(initialUiState(), {
      type: 'run:start',
      contractFile: 'waiting.yaml',
    });
    expect(stripAnsi(renderContractInfo(state, context()).join('\n'))).toContain('waiting.yaml');
  });
});

describe('execution list', () => {
  it('highlights only the running row and shows a cyan marker', () => {
    let state = loadedState();
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'contract' });
    state = applyValidationEvent(state, { type: 'phase:success', phase: 'contract', duration: 12 });
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'request' });
    const lines = renderExecutionList(state, context());

    const active = lines.find((line) => line.includes('Execute Apex REST request'));
    const completed = lines.find((line) => line.includes('Load contract configuration'));
    expect(active).toBeDefined();
    expect(completed).toBeDefined();
    expect(active).toContain('\u001b[48;5;236m');
    expect(completed).not.toContain('\u001b[48;5;236m');
    expect(stripAnsi(active ?? '')).toContain('› ▸  Execute Apex REST request');
    expect(stripAnsi(completed ?? '')).toContain('✓  Load contract configuration');
    expect(stripAnsi(completed ?? '')).toContain('12 ms');
    expectFits(lines, 100);
  });

  it('shows the running elapsed placeholder rather than a fake percentage', () => {
    let state = loadedState();
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'fixtures' });
    const lines = renderExecutionList(state, context());
    const active = lines.find((line) => line.includes('Fetch SOQL fixtures'));
    expect(stripAnsi(active ?? '')).toContain('...');
  });

  it('renders failure and skipped states with text markers as well as colour', () => {
    let state = loadedState();
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'request' });
    state = applyValidationEvent(state, {
      type: 'phase:failure',
      phase: 'request',
      error: 'Network error',
    });
    state = applyValidationEvent(state, { type: 'phase:skip', phase: 'fixtures' });
    const text = stripAnsi(renderExecutionList(state, context()).join('\n'));
    expect(text).toContain('✗  Execute Apex REST request');
    expect(text).toContain('–  Fetch SOQL fixtures');
  });

  it('uses ASCII symbols when requested', () => {
    let state = loadedState();
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'request' });
    state = applyValidationEvent(state, { type: 'phase:success', phase: 'contract' });
    const lines = renderExecutionList(state, context({ theme: createTheme(0, ASCII_SYMBOLS) }));
    const text = stripAnsi(lines.join('\n'));
    expect(text).toContain('> >  Execute Apex REST request');
    expect(text).toContain('  +  Load contract configuration');
    expect(text).not.toContain('›');
    expect(text).not.toContain('▸');
  });
});

describe('progress and status', () => {
  it('shows only reported detail lines', () => {
    let state = loadedState();
    state = applyValidationEvent(state, {
      type: 'phase:start',
      phase: 'authentication',
      detail: [
        'Establishing Salesforce JWT Bearer session',
        'Waiting for Salesforce OAuth response',
      ],
    });
    const text = stripAnsi(renderProgress(state, context()).join('\n'));
    expect(text).toContain('AUTHENTICATION');
    expect(text).toContain('Establishing Salesforce JWT Bearer session');
    expect(text).toContain('Waiting for Salesforce OAuth response');
    expect(text).not.toContain('%');
  });

  it('shows keyboard help when toggled', () => {
    let state = loadedState();
    state = { ...state, helpOpen: true };
    const text = stripAnsi(renderProgress(state, context()).join('\n'));
    expect(text).toContain('KEYBOARD');
    expect(text).toContain('Ctrl+C');
  });

  it('renders a status footer with phase progress', () => {
    let state = loadedState();
    state = applyValidationEvent(state, { type: 'phase:start', phase: 'contract' });
    state = applyValidationEvent(state, { type: 'phase:success', phase: 'contract', duration: 3 });
    const text = stripAnsi(renderStatus(state, context()).join('\n'));
    expect(text).toContain('RUNNING');
    expect(text).toContain('1/12');
    expect(text).toContain('Cancel');
  });
});

function error(index: number): ValidationError {
  return {
    field: `allowances -> ${index} -> remainingAllowance`,
    category: 'schema',
    message: 'must be number',
    rule: 'type',
    expected: 'number',
    actual: 'string "42"',
  };
}

const INVALID_OUTCOME: RunOutcome = {
  kind: 'report',
  contractFailure: true,
  exitCode: 1,
  report: {
    spec_endpoint: '/services/apexrest/contacts',
    endpoint_method: 'POST',
    response_code: 200,
    response_time: 142,
    isValid: false,
    errors: [error(0)],
  },
};

describe('result panel', () => {
  it('renders a successful contract summary', () => {
    const outcome: RunOutcome = {
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: {
        spec_endpoint: '/services/apexrest/contacts',
        endpoint_method: 'POST',
        response_code: 200,
        response_time: 142,
        isValid: true,
        errors: [],
      },
    };
    const lines = renderResultPanel(outcome, context());
    const text = stripAnsi(lines.join('\n'));
    expect(text).toContain('VALIDATION RESULT');
    expect(text).toContain('CONTRACT VALID');
    expect(text).toContain('200 OK');
    expect(text).toContain('PASSED');
    expect(text).toContain('ALL CHECKS PASSED');
    expect(text).toContain('0 schema violations');
    expect(text).not.toContain('VALIDATION ERRORS');
  });

  it('renders a failed contract with AJV details and actual values', () => {
    const lines = renderResultPanel(INVALID_OUTCOME, context());
    const text = stripAnsi(lines.join('\n'));
    expect(text).toContain('CONTRACT VIOLATION');
    expect(text).toContain('FAILED');
    expect(text).toContain('allowances[0].remainingAllowance');
    expect(text).toContain('Rule');
    expect(text).toContain('Expected');
    expect(text).toContain('Actual');
    expect(text).toContain('string "42"');
  });

  it('renders a tool error without inventing metrics', () => {
    const outcome: RunOutcome = {
      kind: 'error',
      phase: 'authentication',
      message: 'Authentication failed: invalid client',
      exitCode: 2,
    };
    const text = stripAnsi(renderResultPanel(outcome, context()).join('\n'));
    expect(text).toContain('VALIDATION COULD NOT COMPLETE');
    expect(text).toContain('Salesforce authentication');
    expect(text).toContain('Authentication failed');
    expect(text).toContain('exit code 2');
  });

  it('renders verbose SOQL query timing and wraps it in narrow terminals', () => {
    const outcome: RunOutcome = {
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: {
        spec_endpoint: '/services/apexrest/contacts',
        endpoint_method: 'GET',
        response_code: 200,
        response_time: 142,
        isValid: true,
        errors: [],
        warnings: [],
        soqlExecutions: [
          {
            source: 'endpoint',
            query: 'SELECT Id, Name FROM Account WHERE IsActive = true',
            executionTimeMs: 3.5,
            timing: 'server',
            rows: 1,
          },
        ],
        metrics: {
          status: 'collected',
        },
      },
    };
    const lines = renderResultPanel(outcome, context({ width: 40, compact: true, verbose: true }));
    const text = stripAnsi(lines.join('\n'));
    expect(text).toContain('SOQL QUERIES');
    expect(text).toContain('3.50 ms server');
    expect(text).toContain('SELECT Id, Name FROM Account');
    expectFits(lines, 40);
  });

  it('fits narrow widths', () => {
    const lines = renderResultPanel(INVALID_OUTCOME, context({ width: 40, compact: true }));
    expectFits(lines, 40);
  });

  it('suggests interactive inspection only when errors exist', () => {
    expect(stripAnsi(renderInspectHint(context(), 0).join('\n'))).toBe('');
    expect(stripAnsi(renderInspectHint(context(), 2).join('\n'))).toContain('--inspect');
  });
});

describe('error list', () => {
  it('keeps large collections compact', () => {
    const errors = Array.from({ length: 8 }, (_, index) => error(index));
    const text = stripAnsi(renderValidationErrors(errors, context()).join('\n'));
    expect(text).toContain('1.');
    expect(text).toContain('5.');
    expect(text).not.toContain('6.');
    expect(text).toContain('3 more errors');
    expect(text).toContain('--inspect');
  });

  it('shows every error in verbose mode', () => {
    const errors = Array.from({ length: 8 }, (_, index) => error(index));
    const text = stripAnsi(renderValidationErrors(errors, context({ verbose: true })).join('\n'));
    expect(text).toContain('8.');
    expect(text).not.toContain('more errors');
  });
});
