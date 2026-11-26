/**
 * components/status.ts — one-line footer with state and keyboard hints.
 */

import type { UiState } from '../state.js';
import type { ViewContext } from '../layout.js';
import { alignRight } from '../text.js';

export function renderStatus(state: UiState, context: ViewContext): string[] {
  const { theme } = context;
  const completed = state.phases.filter(
    (phase) => phase.status === 'success' || phase.status === 'failure'
  ).length;
  const total = state.phases.length;

  let label: string;
  let style: (text: string) => string;

  if (state.helpOpen) {
    label = 'HELP';
    style = theme.accent;
  } else if (state.status === 'running') {
    label = 'RUNNING';
    style = theme.accent;
  } else if (state.status === 'completed') {
    if (state.outcome?.kind === 'error' || state.outcome?.exitCode === 2) {
      label = 'TOOL ERROR';
      style = theme.failure;
    } else if (state.outcome?.kind === 'report' && state.outcome.report.isValid) {
      label = 'PASSED';
      style = theme.success;
    } else {
      label = 'FAILED';
      style = theme.failure;
    }
  } else {
    label = 'READY';
    style = theme.muted;
  }

  const left = ` ${style(label)} ${theme.dim(`${completed}/${total}`)}`;

  let hint: string;
  if (state.status === 'running') {
    hint = `${theme.accent('[?]')} ${theme.muted('Help')}   ${theme.accent('[Ctrl+C]')} ${theme.muted('Cancel')}`;
  } else if (state.helpOpen) {
    hint = `${theme.accent('[?]')} ${theme.muted('Close help')}`;
  } else {
    hint = '';
  }

  if (!hint || context.width < 52) return [left];
  return [alignRight(left, hint, context.width)];
}
