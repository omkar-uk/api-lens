/**
 * components/header.ts — application identity and keyboard hint.
 */

import type { UiState } from '../state.js';
import type { ViewContext } from '../layout.js';
import { alignRight } from '../text.js';

export function renderHeader(state: UiState, context: ViewContext): string[] {
  const { theme } = context;
  const fullyRevealed = state.startupFrame >= 2;

  const name = fullyRevealed
    ? theme.bold(theme.identity('api-lens'))
    : state.startupFrame === 1
      ? theme.identity('api-lens')
      : theme.muted('api-lens');

  const help = context.width >= 58 ? theme.accent('[?] Help') : '';

  if (context.compact) {
    const top = help ? alignRight(` ${name}`, help, context.width) : ` ${name}`;
    if (state.startupFrame === 0) return [top];
    return [top, ` ${theme.muted('Salesforce contract validation')}`];
  }

  const description = theme.secondary('Salesforce Apex REST Contract Validation');
  const descriptionLine = help ? alignRight(description, help, context.width) : description;

  if (state.startupFrame === 0) {
    return [` ${name}`];
  }

  return [` ${name}`, '', descriptionLine];
}
