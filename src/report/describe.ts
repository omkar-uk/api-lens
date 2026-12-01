/**
 * report/describe.ts
 *
 * Converts a raw JSON value into a short, safe description for validation
 * error reports. Kept outside the TUI so the engine and every presenter use
 * the same wording.
 */

import { redactSecrets } from './sanitize.js';

/* eslint-disable no-control-regex */
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

function clean(text: string, maxLength: number): string {
  const safe = redactSecrets(text.replace(CONTROL_CHARACTERS, '')).replace(/\s+/g, ' ');
  return safe.length > maxLength ? `${safe.slice(0, Math.max(0, maxLength - 1))}…` : safe;
}

/**
 * Example: `string "not-a-number"`, `number 42`, `array`, `object`, `null`.
 * Objects and arrays are described by type only to avoid dumping response data.
 */
export function describeActualValue(value: unknown, maxLength = 48): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  if (typeof value === 'string') {
    return `string ${JSON.stringify(clean(value, Math.max(8, maxLength - 8)))}`;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return `${typeof value} ${String(value)}`;
  }
  return typeof value;
}
