/**
 * components/error-list.ts — compact, readable AJV error presentation.
 */

import type { ValidationError } from '../../report/index.js';
import { GUTTER, sectionHeading, truncateMiddleFor, type ViewContext } from '../layout.js';
import {
  prettyFieldPath,
  sanitizeUntrusted,
  visibleWidth,
  wrapText,
} from '../text.js';

export interface ErrorListOptions {
  limit?: number;
  showHeading?: boolean;
  /** Used by the interactive inspector to show one selected error at a time. */
  startIndex?: number;
}

function errorLabel(
  context: ViewContext,
  label: string,
  value: string,
  style: (text: string) => string
): string {
  const labelWidth = context.width < 60 ? 10 : 12;
  const prefix = `${GUTTER}${GUTTER}`;
  const available = Math.max(6, context.width - visibleWidth(prefix) - labelWidth);
  return `${prefix}${context.theme.muted(label.padEnd(labelWidth))}${style(truncateMiddleFor(context, value, available))}`;
}

export function renderValidationErrors(
  errors: readonly ValidationError[],
  context: ViewContext,
  options: ErrorListOptions = {}
): string[] {
  const { theme } = context;
  const lines: string[] = [];
  if (options.showHeading !== false) {
    lines.push(sectionHeading(context, 'Validation errors'));
  }

  const limit = options.limit ?? (context.verbose ? errors.length : Math.min(errors.length, 5));
  const start = options.startIndex ?? 0;
  const selected = errors.slice(start, start + limit);

  selected.forEach((error, offset) => {
    const number = start + offset + 1;
    const field = prettyFieldPath(error.field);
    lines.push(
      `${GUTTER}${theme.muted(`${number}.`)} ${theme.schema(truncateMiddleFor(context, field, Math.max(8, context.width - 4)))}`
    );

    if (error.rule) {
      lines.push(errorLabel(context, 'Rule', error.rule, theme.info));
    }
    if (error.expected !== undefined) {
      lines.push(errorLabel(context, 'Expected', sanitizeUntrusted(error.expected), theme.success));
    }
    if (error.actual !== undefined) {
      lines.push(errorLabel(context, 'Actual', sanitizeUntrusted(error.actual), theme.warning));
    }

    const message = sanitizeUntrusted(error.message).replace(/\s+/g, ' ').trim();
    const messagePrefix = `${GUTTER}${GUTTER}${theme.muted('Message'.padEnd(context.width < 60 ? 10 : 12))}`;
    const messageWidth = Math.max(8, context.width - visibleWidth(messagePrefix));
    const wrapped = wrapText(message, messageWidth);
    if (wrapped.length === 0) {
      lines.push(`${messagePrefix}${theme.secondary('')}`);
    } else {
      wrapped.forEach((part, index) => {
        lines.push(
          index === 0
            ? `${messagePrefix}${theme.secondary(part)}`
            : `${' '.repeat(visibleWidth(messagePrefix))}${theme.secondary(part)}`
        );
      });
    }

    if (offset < selected.length - 1) lines.push('');
  });

  if (!options.showHeading && lines.length > 0 && errors.length > selected.length) {
    lines.push('');
  }

  if (errors.length > selected.length) {
    const remaining = errors.length - selected.length;
    const noun = remaining === 1 ? 'error' : 'errors';
    lines.push(
      `${GUTTER}${theme.muted(`${theme.symbols.ellipsis} ${remaining} more ${noun}`)}` +
        `${theme.accent('  --inspect')}${theme.muted(' to browse')}`
    );
  }

  return lines;
}
