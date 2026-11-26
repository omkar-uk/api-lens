/**
 * tui/inspector.ts
 *
 * Optional error-inspection mode. It is a small state machine plus a pure
 * renderer, kept separate from the live validation view.
 */

import type { ValidationError } from '../report/index.js';
import { isPrintable, type ParsedKey } from './keyboard.js';
import {
  sectionHeading,
  truncateFor,
  truncateMiddleFor,
  type ViewContext,
} from './layout.js';
import { padEndVisible, prettyFieldPath, sanitizeUntrusted, wrapText } from './text.js';

export interface InspectorState {
  open: boolean;
  errors: readonly ValidationError[];
  filter: string;
  editing: boolean;
  selected: number;
}

export interface InspectorResult {
  state: InspectorState;
  close: boolean;
}

export function createInspectorState(errors: readonly ValidationError[]): InspectorState {
  return {
    open: errors.length > 0,
    errors,
    filter: '',
    editing: false,
    selected: 0,
  };
}

function haystack(error: ValidationError): string {
  return [error.field, error.rule, error.expected, error.actual, error.message]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
}

export function filteredErrors(state: InspectorState): ValidationError[] {
  const needle = state.filter.trim().toLowerCase();
  if (!needle) return [...state.errors];
  return state.errors.filter((error) => haystack(error).includes(needle));
}

function clampSelection(state: InspectorState): InspectorState {
  const count = filteredErrors(state).length;
  if (count === 0) return { ...state, selected: 0 };
  const selected = Math.min(Math.max(0, state.selected), count - 1);
  return selected === state.selected ? state : { ...state, selected };
}

export function applyInspectorKey(
  state: InspectorState,
  key: ParsedKey,
  pageSize = 5
): InspectorResult {
  if (key.type === 'ctrlc') return { state, close: true };

  if (state.editing) {
    switch (key.type) {
      case 'escape':
        return {
          state: clampSelection({ ...state, filter: '', editing: false, selected: 0 }),
          close: false,
        };
      case 'enter':
        return { state: clampSelection({ ...state, editing: false }), close: false };
      case 'backspace':
      case 'delete':
        return {
          state: clampSelection({
            ...state,
            filter: Array.from(state.filter).slice(0, -1).join(''),
            selected: 0,
          }),
          close: false,
        };
      case 'char':
        if (isPrintable(key) && Array.from(state.filter).length < 80) {
          return {
            state: clampSelection({ ...state, filter: state.filter + key.char, selected: 0 }),
            close: false,
          };
        }
        return { state, close: false };
      default:
        return { state, close: false };
    }
  }

  switch (key.type) {
    case 'escape':
      if (state.filter.length > 0) {
        return { state: clampSelection({ ...state, filter: '', selected: 0 }), close: false };
      }
      return { state, close: true };
    case 'enter':
      return { state, close: true };
    case 'up':
      return { state: clampSelection({ ...state, selected: state.selected - 1 }), close: false };
    case 'down':
      return { state: clampSelection({ ...state, selected: state.selected + 1 }), close: false };
    case 'pageup':
      return {
        state: clampSelection({ ...state, selected: state.selected - pageSize }),
        close: false,
      };
    case 'pagedown':
      return {
        state: clampSelection({ ...state, selected: state.selected + pageSize }),
        close: false,
      };
    case 'home':
      return { state: { ...state, selected: 0 }, close: false };
    case 'end':
      return {
        state: clampSelection({
          ...state,
          selected: Math.max(0, filteredErrors(state).length - 1),
        }),
        close: false,
      };
    case 'char':
      if (key.char === 'q' || key.char === 'Q') return { state, close: true };
      if (key.char === '/' || key.char === 'f') {
        return { state: { ...state, editing: true }, close: false };
      }
      if (key.char === 'j') {
        return { state: clampSelection({ ...state, selected: state.selected + 1 }), close: false };
      }
      if (key.char === 'k') {
        return { state: clampSelection({ ...state, selected: state.selected - 1 }), close: false };
      }
      return { state, close: false };
    default:
      return { state, close: false };
  }
}

function detailLines(error: ValidationError, context: ViewContext): string[] {
  const { theme } = context;
  const labelWidth = context.width < 60 ? 10 : 12;
  const prefix = `  `;
  const valueWidth = Math.max(8, context.width - prefix.length - labelWidth);
  const rows: string[] = [];
  const row = (label: string, value: string, style: (text: string) => string) =>
    rows.push(
      `${prefix}${theme.muted(label.padEnd(labelWidth))}${style(truncateMiddleFor(context, value, valueWidth))}`
    );

  if (error.rule) row('Rule', error.rule, theme.info);
  if (error.expected !== undefined)
    row('Expected', sanitizeUntrusted(error.expected), theme.success);
  if (error.actual !== undefined) row('Actual', sanitizeUntrusted(error.actual), theme.warning);

  const message = sanitizeUntrusted(error.message).replace(/\s+/g, ' ').trim();
  const wrapped = wrapText(message, Math.max(8, context.width - prefix.length - labelWidth));
  wrapped.slice(0, 3).forEach((line, index) => {
    rows.push(
      index === 0
        ? `${prefix}${theme.muted('Message'.padEnd(labelWidth))}${theme.secondary(line)}`
        : `${' '.repeat(prefix.length + labelWidth)}${theme.secondary(line)}`
    );
  });

  return rows;
}

export function renderInspector(state: InspectorState, context: ViewContext): string[] {
  const { theme } = context;
  const filtered = filteredErrors(state);
  const lines: string[] = [];

  const countText =
    filtered.length === state.errors.length
      ? `${state.errors.length} ${state.errors.length === 1 ? 'error' : 'errors'}`
      : `${filtered.length} of ${state.errors.length} errors`;
  lines.push(sectionHeading(context, 'Validation errors'));
  lines.push(`  ${theme.muted(countText)}`);

  const listRows = Math.max(3, Math.min(10, context.height - 14));
  const selected = Math.min(state.selected, Math.max(0, filtered.length - 1));
  const half = Math.floor(listRows / 2);
  const maxStart = Math.max(0, filtered.length - listRows);
  const start = Math.min(Math.max(0, selected - half), maxStart);
  const visible = filtered.slice(start, start + listRows);

  if (filtered.length === 0) {
    lines.push(`  ${theme.muted('No errors match the current filter.')}`);
  } else {
    if (start > 0) {
      lines.push(`  ${theme.dim(theme.symbols.ellipsis)} ${theme.muted(`${start} above`)}`);
    }
    visible.forEach((error, offset) => {
      const index = start + offset;
      const isSelected = index === selected;
      const marker = isSelected ? theme.accent(`${theme.symbols.selected} `) : '  ';
      const field = prettyFieldPath(error.field);
      const line = `${marker}${theme.muted(String(index + 1).padStart(3))}  ${theme.schema(field)}`;
      lines.push(
        isSelected
          ? theme.activeRow(padEndVisible(truncateFor(context, line), context.width))
          : truncateFor(context, line)
      );
    });
    const below = filtered.length - (start + visible.length);
    if (below > 0) {
      lines.push(`  ${theme.dim(theme.symbols.ellipsis)} ${theme.muted(`${below} below`)}`);
    }
  }

  const current = filtered[selected];
  if (current) {
    lines.push('');
    lines.push(
      `  ${theme.schema(truncateMiddleFor(context, prettyFieldPath(current.field), Math.max(8, context.width - 2)))}`
    );
    lines.push(...detailLines(current, context));
  }

  lines.push('');
  if (state.editing) {
    const cursor = theme.symbols.ellipsis === '…' ? '▌' : '|';
    lines.push(`  ${theme.accent('/')} ${theme.primary(state.filter)}${theme.accent(cursor)}`);
    lines.push(
      `  ${theme.muted(`Type to filter ${theme.symbols.pending} Enter apply ${theme.symbols.pending} Esc clear`)}`
    );
  } else {
    lines.push(`  ${theme.muted(state.filter ? `Filter: ${state.filter}` : '/ filter')}`);
    lines.push(
      `  ${theme.muted(`j/k move ${theme.symbols.pending} PgUp/PgDn page ${theme.symbols.pending} / filter ${theme.symbols.pending} Esc clear ${theme.symbols.pending} q exit`)}`
    );
  }

  return lines;
}
