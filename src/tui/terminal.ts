/**
 * tui/terminal.ts
 *
 * Terminal capability detection and the single terminal-session lifecycle.
 *
 * Responsibilities:
 * - decide whether the interactive UI is allowed (pure `resolveUiMode`)
 * - enable/disable raw mode
 * - hide/show the cursor
 * - subscribe/unsubscribe from keyboard, resize and signal events
 * - restore every resource on every exit path
 *
 * No business logic lives here.
 */

import { emitKeypressEvents } from 'node:readline';
import { detectColorLevel, detectUnicode, type ColorLevel } from './theme.js';
import { decodeKey, type ParsedKey, type RawKeyEvent } from './keyboard.js';
import { type SignalTarget } from './signals.js';

export interface UiModeOptions {
  /** False when `--no-ui` was passed. */
  ui?: boolean;
  json?: boolean;
  /** True when `--no-color` was passed. */
  colorDisabled?: boolean;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  env?: NodeJS.ProcessEnv;
}

export type UiMode =
  | { enabled: true }
  | {
      enabled: false;
      reason: 'no-ui' | 'json' | 'non-tty' | 'ci' | 'dumb-terminal' | 'no-color';
    };

function envFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  const value = env[key];
  if (value === undefined) return false;
  return !['', '0', 'false', 'no', 'off'].includes(value.toLowerCase());
}

/** Pure, testable rule for whether the TUI may initialise. */
export function resolveUiMode(options: UiModeOptions): UiMode {
  const env = options.env ?? process.env;
  if (options.ui === false) return { enabled: false, reason: 'no-ui' };
  if (options.json) return { enabled: false, reason: 'json' };
  if (!options.stdinIsTTY || !options.stdoutIsTTY) {
    return { enabled: false, reason: 'non-tty' };
  }
  if (envFlag(env, 'CI')) return { enabled: false, reason: 'ci' };
  if (env['TERM'] === 'dumb') return { enabled: false, reason: 'dumb-terminal' };
  if (options.colorDisabled) return { enabled: false, reason: 'no-color' };
  if (Object.prototype.hasOwnProperty.call(env, 'NO_COLOR') && env['FORCE_COLOR'] === undefined) {
    return { enabled: false, reason: 'no-color' };
  }
  return { enabled: true };
}

export interface TerminalCapabilities {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  interactive: boolean;
  columns: number;
  rows: number;
  colorLevel: ColorLevel;
  unicode: boolean;
}

function parseDimension(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

export interface CapabilityOptions {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  env?: NodeJS.ProcessEnv;
  colorDisabled?: boolean;
  forceAscii?: boolean;
}

export function detectCapabilities(options: CapabilityOptions = {}): TerminalCapabilities {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const env = options.env ?? process.env;
  const stdinIsTTY = stdin.isTTY === true;
  const stdoutIsTTY = stdout.isTTY === true;

  const columns = parseDimension(stdout.columns, 80);
  const rows = parseDimension(stdout.rows, 24);

  return {
    stdinIsTTY,
    stdoutIsTTY,
    interactive: stdinIsTTY && stdoutIsTTY,
    columns,
    rows,
    colorLevel: detectColorLevel({
      env,
      isTTY: stdoutIsTTY,
      ...(options.colorDisabled !== undefined ? { disabled: options.colorDisabled } : {}),
    }),
    unicode: detectUnicode({
      env,
      ...(options.forceAscii !== undefined ? { forceAscii: options.forceAscii } : {}),
    }),
  };
}

export interface TerminalSessionOptions {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  env?: NodeJS.ProcessEnv;
  colorDisabled?: boolean;
  forceAscii?: boolean;
  signalTarget?: SignalTarget;
  /** Test seam: called instead of re-raising the signal. */
  onTerminate?: (signal: 'SIGINT' | 'SIGTERM') => void;
  onKey?: (key: ParsedKey) => void;
  onResize?: (capabilities: TerminalCapabilities) => void;
}

const HIDE_CURSOR = '\u001b[?25l';
const SHOW_CURSOR = '\u001b[?25h';

export class TerminalSession {
  private readonly stdin: NodeJS.ReadStream;
  private readonly stdout: NodeJS.WriteStream;
  private readonly env: NodeJS.ProcessEnv;
  private readonly signalTarget: SignalTarget;
  private readonly onTerminate: (signal: 'SIGINT' | 'SIGTERM') => void;
  private capabilities: TerminalCapabilities;
  private readonly colorDisabled: boolean | undefined;
  private readonly forceAscii: boolean | undefined;

  private started = false;
  private disposed = false;
  private terminated = false;
  private renderFailed = false;
  private wasRaw = false;
  private wasPaused = true;

  private keyHandler: ((key: ParsedKey) => void) | undefined;
  private resizeHandler: ((capabilities: TerminalCapabilities) => void) | undefined;

  private readonly handleKeypress = (
    input: string | undefined,
    key: RawKeyEvent | undefined
  ): void => {
    this.keyHandler?.(decodeKey(input, key));
  };

  private readonly handleResize = (): void => {
    this.capabilities = detectCapabilities({
      stdin: this.stdin,
      stdout: this.stdout,
      env: this.env,
      ...(this.colorDisabled !== undefined ? { colorDisabled: this.colorDisabled } : {}),
      ...(this.forceAscii !== undefined ? { forceAscii: this.forceAscii } : {}),
    });
    this.resizeHandler?.(this.capabilities);
  };

  private readonly handleSigint = (): void => {
    this.terminate('SIGINT');
  };

  private readonly handleSigterm = (): void => {
    this.terminate('SIGTERM');
  };

  constructor(options: TerminalSessionOptions) {
    this.stdin = options.stdin;
    this.stdout = options.stdout;
    this.env = options.env ?? process.env;
    this.signalTarget = options.signalTarget ?? process;
    this.onTerminate =
      options.onTerminate ??
      ((signal) => {
        // Default behaviour after our listeners are removed: let the OS deliver
        // the signal to the process, preserving conventional 130/143 statuses.
        process.kill(process.pid, signal);
      });
    this.keyHandler = options.onKey;
    this.resizeHandler = options.onResize;
    this.colorDisabled = options.colorDisabled;
    this.forceAscii = options.forceAscii;
    this.capabilities = detectCapabilities({
      stdin: this.stdin,
      stdout: this.stdout,
      env: this.env,
      ...(options.colorDisabled !== undefined ? { colorDisabled: options.colorDisabled } : {}),
      ...(options.forceAscii !== undefined ? { forceAscii: options.forceAscii } : {}),
    });
  }

  getCapabilities(): TerminalCapabilities {
    return this.capabilities;
  }

  isRenderable(): boolean {
    return !this.renderFailed && !this.disposed;
  }

  setKeyHandler(handler: ((key: ParsedKey) => void) | undefined): void {
    this.keyHandler = handler;
  }

  setResizeHandler(handler: ((capabilities: TerminalCapabilities) => void) | undefined): void {
    this.resizeHandler = handler;
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;

    this.wasPaused = this.stdin.isPaused();
    this.wasRaw = this.stdin.isRaw === true;
    if (this.stdin.isTTY && typeof this.stdin.setRawMode === 'function') {
      this.stdin.setRawMode(true);
    }
    this.stdin.resume();

    emitKeypressEvents(this.stdin);
    this.stdin.on('keypress', this.handleKeypress);
    this.stdout.on('resize', this.handleResize);
    this.signalTarget.on('SIGINT', this.handleSigint);
    this.signalTarget.on('SIGTERM', this.handleSigterm);

    this.write(HIDE_CURSOR);
  }

  /** Safe write: a rendering failure disables the UI but never the validation. */
  write(text: string): void {
    if (this.renderFailed) return;
    try {
      this.stdout.write(text);
    } catch {
      this.renderFailed = true;
    }
  }

  /** Stop drawing and restore the terminal immediately. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.started) {
      this.stdin.removeListener('keypress', this.handleKeypress);
      this.stdout.removeListener('resize', this.handleResize);
      this.signalTarget.removeListener('SIGINT', this.handleSigint);
      this.signalTarget.removeListener('SIGTERM', this.handleSigterm);

      if (this.stdin.isTTY && typeof this.stdin.setRawMode === 'function') {
        try {
          this.stdin.setRawMode(this.wasRaw);
        } catch {
          // Terminal already gone; nothing else to restore.
        }
      }
      if (this.wasPaused) {
        try {
          this.stdin.pause();
        } catch {
          // Ignore a closed stdin.
        }
      }
      this.write(SHOW_CURSOR);
    }
    this.keyHandler = undefined;
    this.resizeHandler = undefined;
  }

  /** Called on Ctrl+C / SIGINT / SIGTERM. Restores the terminal, then exits. */
  terminate(signal: 'SIGINT' | 'SIGTERM'): void {
    if (this.terminated) return;
    this.terminated = true;
    this.dispose();
    this.onTerminate(signal);
  }
}
