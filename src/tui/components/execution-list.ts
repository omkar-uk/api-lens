/**
 * components/execution-list.ts — the validation pipeline.
 *
 * The active row is the visual anchor: a cyan marker, a bright label and a
 * subtle background that spans the usable width. Completed rows stay quiet so
 * the eye follows the running step.
 */

import type { PhaseState, UiState } from '../state.js';
import { sectionHeading, truncateFor, type ViewContext } from '../layout.js';
import { formatDuration, padEndVisible, visibleWidth } from '../text.js';

function markerFor(phase: PhaseState, state: UiState, context: ViewContext): string {
  const { theme } = context;
  const symbols = theme.symbols;

  switch (phase.status) {
    case 'success':
      return theme.success(symbols.success);
    case 'failure':
      return theme.failure(symbols.failure);
    case 'skipped':
      return theme.dim(symbols.skipped);
    case 'running': {
      const frames = symbols.spinner;
      const frame = context.animated ? frames[state.spinFrame % frames.length] : symbols.running;
      return theme.accent(frame ?? symbols.running);
    }
    case 'pending':
    default:
      return theme.muted(symbols.pending);
  }
}

function labelStyle(phase: PhaseState, context: ViewContext): (text: string) => string {
  const { theme } = context;
  if (phase.status === 'running') return (text) => theme.bold(theme.primary(text));
  if (phase.status === 'failure') return theme.failure;
  if (phase.status === 'skipped') return theme.dim;
  return theme.secondary;
}

function durationStyle(phase: PhaseState, context: ViewContext): (text: string) => string {
  const { theme } = context;
  if (phase.status === 'failure') return theme.failure;
  if (phase.status === 'running') return theme.muted;
  return theme.muted;
}

function renderRow(phase: PhaseState, state: UiState, context: ViewContext): string {
  const { theme } = context;
  const active = phase.status === 'running';
  const prefixText = active ? `${theme.symbols.selected} ` : '  ';
  const prefix = active ? theme.accent(prefixText) : prefixText;
  const marker = markerFor(phase, state, context);

  const durationText =
    phase.status === 'running'
      ? '...'
      : phase.status === 'pending' || phase.status === 'skipped'
        ? ''
        : formatDuration(phase.duration);
  const duration = durationText ? durationStyle(phase, context)(durationText) : '';

  const fixedWidth =
    visibleWidth(prefixText) + visibleWidth(theme.symbols.pending) + 2 + visibleWidth(durationText);
  const labelWidth = Math.max(4, context.width - fixedWidth - 1);
  const label = labelStyle(phase, context)(truncateFor(context, phase.label, labelWidth));

  const left = `${prefix}${marker}  ${label}`;
  const gap = Math.max(1, context.width - visibleWidth(left) - visibleWidth(duration));
  let line = `${left}${' '.repeat(gap)}${duration}`;

  if (active) {
    line = padEndVisible(line, context.width);
    return theme.activeRow(line);
  }
  return line;
}

export function renderExecutionList(state: UiState, context: ViewContext): string[] {
  const lines: string[] = [sectionHeading(context, 'Validation pipeline')];
  for (const phase of state.phases) {
    lines.push(renderRow(phase, state, context));
  }
  return lines;
}
