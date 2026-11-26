/**
 * tui/layout.ts
 *
 * Shared layout primitives for the presentation components. Components return
 * plain arrays of already-styled single lines; the renderer guarantees that no
 * line exceeds the viewport width.
 */

import type { Theme } from './theme.js';
import { padEndVisible, truncate, truncateMiddle, visibleWidth, wrapText } from './text.js';

export interface ViewContext {
  /** Usable content width in terminal cells (never includes the final column). */
  width: number;
  /** Terminal rows; used to decide how much detail to show. */
  height: number;
  theme: Theme;
  compact: boolean;
  verbose: boolean;
  /** When false, the running marker is static rather than a spinner. */
  animated: boolean;
}

export const GUTTER = '  ';

export function sectionHeading(context: ViewContext, title: string): string {
  return context.theme.muted(context.theme.bold(title.toUpperCase()));
}

export function blank(): string {
  return '';
}

export function indent(text: string, context: ViewContext, level = 1): string {
  return `${GUTTER.repeat(level)}${text}`;
}

/** Two-column label/value row with an optional custom value renderer. */
export function labelValue(
  context: ViewContext,
  label: string,
  value: string,
  options: { labelWidth?: number; style?: (text: string) => string } = {}
): string {
  const labelWidth = options.labelWidth ?? (context.width < 60 ? 12 : 16);
  const style = options.style ?? context.theme.secondary;
  const prefix = GUTTER;
  const labelText = padEndVisible(context.theme.muted(label), labelWidth);
  const available = Math.max(4, context.width - visibleWidth(prefix) - labelWidth);
  const safeValue = truncate(value, available);
  return `${prefix}${labelText}${style(safeValue)}`;
}

/** Wrap a message to the available width, preserving the left gutter. */
export function wrappedMessage(
  context: ViewContext,
  message: string,
  options: { indentLevel?: number; style?: (text: string) => string } = {}
): string[] {
  const level = options.indentLevel ?? 1;
  const prefix = GUTTER.repeat(level);
  const width = Math.max(8, context.width - visibleWidth(prefix));
  const style = options.style ?? context.theme.secondary;
  return wrapText(message, width).map((line) => `${prefix}${style(line)}`);
}

/** A single-line key/value row used by the result panel. */
export function metricRow(
  context: ViewContext,
  label: string,
  value: string,
  style: (text: string) => string
): string {
  return labelValue(context, label, value, { labelWidth: 16, style });
}

/** Join style fragments without introducing alignment problems. */
export function fragments(
  theme: Theme,
  parts: Array<{ text: string; style?: (text: string) => string }>
): string {
  return parts
    .map((part) => (part.style ? part.style(part.text) : theme.secondary(part.text)))
    .join('');
}

/** Truncate using the symbol set selected for this terminal. */
export function truncateFor(
  context: ViewContext,
  text: string,
  maxWidth = context.width
): string {
  return truncate(text, maxWidth, context.theme.symbols.ellipsis);
}

/** Middle-truncate using the symbol set selected for this terminal. */
export function truncateMiddleFor(context: ViewContext, text: string, maxWidth: number): string {
  return truncateMiddle(text, maxWidth, context.theme.symbols.ellipsis);
}

/** Fit a completed line to the viewport width. */
export function fitLine(context: ViewContext, line: string): string {
  return truncateFor(context, line);
}
