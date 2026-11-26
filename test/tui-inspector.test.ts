import { describe, expect, it } from 'vitest';
import type { ValidationError } from '../src/report/index.js';
import {
  applyInspectorKey,
  createInspectorState,
  filteredErrors,
  renderInspector,
} from '../src/tui/inspector.js';
import type { ParsedKey } from '../src/tui/keyboard.js';
import type { ViewContext } from '../src/tui/layout.js';
import { stripAnsi, visibleWidth } from '../src/tui/text.js';
import { UNICODE_SYMBOLS, createTheme } from '../src/tui/theme.js';

function error(index: number, field = `items -> ${index} -> value`): ValidationError {
  return {
    field,
    message: index % 2 === 0 ? 'must be number' : 'must be string',
    rule: 'type',
    expected: index % 2 === 0 ? 'number' : 'string',
    actual: index % 2 === 0 ? 'string "42"' : 'number 7',
  };
}

const ERRORS = [error(0), error(1, 'name'), error(2), error(3, 'email')];

function context(overrides: Partial<ViewContext> = {}): ViewContext {
  return {
    width: 100,
    height: 30,
    theme: createTheme(0, UNICODE_SYMBOLS),
    compact: false,
    verbose: false,
    animated: false,
    ...overrides,
  };
}

function press(state: ReturnType<typeof createInspectorState>, key: ParsedKey) {
  return applyInspectorKey(state, key, 2);
}

describe('inspector state', () => {
  it('opens only when there are errors', () => {
    expect(createInspectorState([]).open).toBe(false);
    expect(createInspectorState(ERRORS).open).toBe(true);
  });

  it('filters on field, rule, expected, actual and message', () => {
    const state = createInspectorState(ERRORS);
    expect(filteredErrors({ ...state, filter: 'email' })).toHaveLength(1);
    expect(filteredErrors({ ...state, filter: 'number' })).toHaveLength(4);
    expect(filteredErrors({ ...state, filter: 'missing' })).toHaveLength(0);
  });

  it('moves the selection and clamps it to the visible result set', () => {
    let state = createInspectorState(ERRORS);
    state = press(state, { type: 'down' }).state;
    state = press(state, { type: 'down' }).state;
    expect(state.selected).toBe(2);

    state = press(state, { type: 'end' }).state;
    expect(state.selected).toBe(ERRORS.length - 1);

    state = press(state, { type: 'home' }).state;
    expect(state.selected).toBe(0);

    state = press(state, { type: 'down' }).state;
    state = { ...state, filter: 'email' };
    state = press(state, { type: 'down' }).state;
    expect(state.selected).toBe(0);
  });

  it('supports incremental filtering and clears it with escape', () => {
    let state = createInspectorState(ERRORS);
    state = press(state, { type: 'char', char: '/' }).state;
    expect(state.editing).toBe(true);

    state = press(state, { type: 'char', char: 'e' }).state;
    state = press(state, { type: 'char', char: 'm' }).state;
    expect(state.filter).toBe('em');

    state = press(state, { type: 'backspace' }).state;
    expect(state.filter).toBe('e');

    const cleared = press(state, { type: 'escape' });
    expect(cleared.close).toBe(false);
    expect(cleared.state.filter).toBe('');
    expect(cleared.state.editing).toBe(false);
  });

  it('closes on q, enter or escape from the list', () => {
    const state = createInspectorState(ERRORS);
    expect(press(state, { type: 'char', char: 'q' }).close).toBe(true);
    expect(press(state, { type: 'enter' }).close).toBe(true);
    expect(press(state, { type: 'escape' }).close).toBe(true);
    expect(press(state, { type: 'ctrlc' }).close).toBe(true);
  });
});

describe('inspector rendering', () => {
  it('renders a selected row, details and controls within the viewport', () => {
    let state = createInspectorState(ERRORS);
    state = press(state, { type: 'down' }).state;
    const lines = renderInspector(state, context({ width: 80 }));
    const text = stripAnsi(lines.join('\n'));

    expect(text).toContain('VALIDATION ERRORS');
    expect(text).toContain('4 errors');
    expect(text).toContain('items[0].value');
    expect(text).toContain('name');
    expect(text).toContain('Expected');
    expect(text).toContain('Actual');
    expect(text).toContain('j/k move');
    expect(lines.every((line) => visibleWidth(line) <= 80)).toBe(true);
  });

  it('renders an empty filtered result without crashing', () => {
    let state = createInspectorState(ERRORS);
    state = { ...state, filter: 'nothing-matches' };
    const text = stripAnsi(renderInspector(state, context()).join('\n'));
    expect(text).toContain('No errors match');
    expect(text).toContain('0 of 4 errors');
  });
});
