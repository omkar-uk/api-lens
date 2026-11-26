/**
 * components/progress.ts — contextual information for the focused phase.
 *
 * Only data the engine actually reported is shown. There are no percentage
 * bars or fabricated sub-steps.
 */

import { focusedPhase, type UiState } from '../state.js';
import { sectionHeading, truncateFor, type ViewContext } from '../layout.js';
import { sanitizeUntrusted, wrapText } from '../text.js';

function helpLines(context: ViewContext): string[] {
  const { theme } = context;
  const rows: Array<[string, string]> = [
    ['?', 'Toggle this help'],
    ['Ctrl+C', 'Cancel validation'],
    ['--inspect', 'Browse validation errors after a failure'],
  ];
  const lines = [sectionHeading(context, 'Keyboard')];
  for (const [key, description] of rows) {
    lines.push(`  ${theme.accent(key.padEnd(10))}${theme.secondary(description)}`);
  }
  return lines;
}

export function renderProgress(state: UiState, context: ViewContext): string[] {
  if (state.helpOpen) return helpLines(context);

  const phase = focusedPhase(state);
  if (!phase) return [];

  const { theme } = context;
  const lines = [sectionHeading(context, phase.heading)];
  const maxLines = context.compact ? 2 : 3;
  const detail = phase.detail ?? [];

  if (detail.length > 0) {
    for (const line of detail.slice(0, maxLines)) {
      lines.push(
        `  ${theme.secondary(truncateFor(context, sanitizeUntrusted(line), Math.max(8, context.width - 2)))}`
      );
    }
    return lines;
  }

  if (phase.status === 'failure' && phase.error) {
    const wrapped = wrapText(sanitizeUntrusted(phase.error), Math.max(8, context.width - 2));
    for (const line of wrapped.slice(0, maxLines)) {
      lines.push(`  ${theme.failure(line)}`);
    }
    return lines;
  }

  if (phase.status === 'running') {
    lines.push(`  ${theme.muted('In progress...')}`);
  } else if (phase.status === 'success') {
    lines.push(`  ${theme.success('Completed')}`);
  }

  return lines;
}
