/**
 * tui/keyboard.ts
 *
 * Small, testable adapter over `node:readline` keypress events. It turns the
 * raw event pair into a stable discriminated union so the presenter never
 * depends on Node's key object shape.
 */

export interface RawKeyEvent {
  name?: string | undefined;
  ctrl?: boolean | undefined;
  meta?: boolean | undefined;
  shift?: boolean | undefined;
  sequence?: string | undefined;
}

export type ParsedKey =
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'left' }
  | { type: 'right' }
  | { type: 'pageup' }
  | { type: 'pagedown' }
  | { type: 'home' }
  | { type: 'end' }
  | { type: 'enter' }
  | { type: 'escape' }
  | { type: 'backspace' }
  | { type: 'delete' }
  | { type: 'tab' }
  | { type: 'ctrlc' }
  | { type: 'ctrlother'; name: string }
  | { type: 'char'; char: string }
  | { type: 'unknown' };

export function decodeKey(input: string | undefined, key: RawKeyEvent | undefined): ParsedKey {
  const name = key?.name ?? '';
  const ctrl = key?.ctrl === true;
  const meta = key?.meta === true;

  if (ctrl && (name === 'c' || input === '\u0003')) return { type: 'ctrlc' };
  if (ctrl && name) return { type: 'ctrlother', name };

  switch (name) {
    case 'up':
      return { type: 'up' };
    case 'down':
      return { type: 'down' };
    case 'left':
      return { type: 'left' };
    case 'right':
      return { type: 'right' };
    case 'pageup':
      return { type: 'pageup' };
    case 'pagedown':
      return { type: 'pagedown' };
    case 'home':
      return { type: 'home' };
    case 'end':
      return { type: 'end' };
    case 'return':
    case 'enter':
      return { type: 'enter' };
    case 'escape':
      return { type: 'escape' };
    case 'backspace':
      return { type: 'backspace' };
    case 'delete':
      return { type: 'delete' };
    case 'tab':
      return { type: 'tab' };
    default:
      break;
  }

  if (!meta && typeof input === 'string' && Array.from(input).length === 1) {
    return { type: 'char', char: input };
  }

  return { type: 'unknown' };
}

export function isPrintable(key: ParsedKey): key is Extract<ParsedKey, { type: 'char' }> {
  if (key.type !== 'char') return false;
  const codePoint = key.char.codePointAt(0);
  if (codePoint === undefined) return false;
  return codePoint >= 0x20 && codePoint !== 0x7f;
}
