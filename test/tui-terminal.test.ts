import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { TerminalSession, detectCapabilities, resolveUiMode } from '../src/tui/terminal.js';
import type { SignalTarget } from '../src/tui/signals.js';

class FakeStdin extends PassThrough {
  isTTY = true;
  isRaw = false;
  rawModes: boolean[] = [];
  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
    this.isRaw = mode;
  }
}

class FakeStdout extends PassThrough {
  isTTY = true;
  columns = 100;
  rows = 30;
}

function streams(): { stdin: FakeStdin; stdout: FakeStdout; output: () => string } {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const chunks: string[] = [];
  stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
  return { stdin, stdout, output: () => chunks.join('') };
}

describe('resolveUiMode', () => {
  const base = { stdinIsTTY: true, stdoutIsTTY: true, env: { TERM: 'xterm-256color' } };

  it('enables the UI on an interactive terminal', () => {
    expect(resolveUiMode(base)).toEqual({ enabled: true });
  });

  it('honours --no-ui', () => {
    expect(resolveUiMode({ ...base, ui: false })).toEqual({ enabled: false, reason: 'no-ui' });
  });

  it('disables the UI for JSON output', () => {
    expect(resolveUiMode({ ...base, json: true })).toEqual({ enabled: false, reason: 'json' });
  });

  it('disables the UI when either stream is not a TTY', () => {
    expect(resolveUiMode({ ...base, stdinIsTTY: false })).toEqual({
      enabled: false,
      reason: 'non-tty',
    });
    expect(resolveUiMode({ ...base, stdoutIsTTY: false })).toEqual({
      enabled: false,
      reason: 'non-tty',
    });
  });

  it('disables the UI in CI', () => {
    expect(resolveUiMode({ ...base, env: { ...base.env, CI: 'true' } })).toEqual({
      enabled: false,
      reason: 'ci',
    });
    expect(resolveUiMode({ ...base, env: { ...base.env, CI: '0' } })).toEqual({ enabled: true });
  });

  it('disables the UI for TERM=dumb', () => {
    expect(resolveUiMode({ ...base, env: { TERM: 'dumb' } })).toEqual({
      enabled: false,
      reason: 'dumb-terminal',
    });
  });

  it('disables the UI when NO_COLOR is present', () => {
    expect(resolveUiMode({ ...base, env: { ...base.env, NO_COLOR: '' } })).toEqual({
      enabled: false,
      reason: 'no-color',
    });
  });

  it('disables the UI when --no-color is passed', () => {
    expect(resolveUiMode({ ...base, colorDisabled: true })).toEqual({
      enabled: false,
      reason: 'no-color',
    });
  });
});

describe('detectCapabilities', () => {
  it('reads dimensions and capabilities from injected streams', () => {
    const { stdin, stdout } = streams();
    const caps = detectCapabilities({
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      env: { TERM: 'xterm-256color', LANG: 'en_US.UTF-8' },
    });
    expect(caps.interactive).toBe(true);
    expect(caps.columns).toBe(100);
    expect(caps.rows).toBe(30);
    expect(caps.colorLevel).toBe(2);
    expect(caps.unicode).toBe(true);
  });
});

describe('TerminalSession', () => {
  function session(extra: Partial<ConstructorParameters<typeof TerminalSession>[0]> = {}) {
    const fake = streams();
    const signals = new EventEmitter();
    const onTerminate = vi.fn();
    const onKey = vi.fn();
    const onResize = vi.fn();
    const instance = new TerminalSession({
      stdin: fake.stdin as unknown as NodeJS.ReadStream,
      stdout: fake.stdout as unknown as NodeJS.WriteStream,
      env: { TERM: 'xterm-256color', LANG: 'en_US.UTF-8' },
      signalTarget: signals as unknown as SignalTarget,
      onTerminate,
      onKey,
      onResize,
      ...extra,
    });
    return { ...fake, signals, onTerminate, onKey, onResize, instance };
  }

  it('enables raw mode and hides the cursor on start', () => {
    const s = session();
    s.instance.start();
    expect(s.stdin.isRaw).toBe(true);
    expect(s.output()).toContain('\u001b[?25l');
  });

  it('decodes keypress events', () => {
    const s = session();
    s.instance.start();
    s.stdin.emit('keypress', '?', { name: '?' });
    expect(s.onKey).toHaveBeenCalledWith({ type: 'char', char: '?' });
  });

  it('recognises Ctrl+C as a cancellation key', () => {
    const s = session();
    s.instance.start();
    s.stdin.emit('keypress', '\u0003', { name: 'c', ctrl: true });
    expect(s.onKey).toHaveBeenCalledWith({ type: 'ctrlc' });
  });

  it('updates dimensions on resize', () => {
    const s = session();
    s.instance.start();
    s.stdout.columns = 40;
    s.stdout.rows = 20;
    s.stdout.emit('resize');
    expect(s.onResize).toHaveBeenCalledWith(expect.objectContaining({ columns: 40, rows: 20 }));
    expect(s.instance.getCapabilities().columns).toBe(40);
  });

  it('keeps explicit colour and ASCII overrides across resize', () => {
    const s = session({ forceAscii: true, colorDisabled: true });
    s.instance.start();
    expect(s.instance.getCapabilities().unicode).toBe(false);
    expect(s.instance.getCapabilities().colorLevel).toBe(0);

    s.stdout.columns = 50;
    s.stdout.emit('resize');
    expect(s.instance.getCapabilities().unicode).toBe(false);
    expect(s.instance.getCapabilities().colorLevel).toBe(0);
  });

  it('restores raw mode and the cursor on dispose', () => {
    const s = session();
    s.instance.start();
    s.instance.dispose();
    expect(s.stdin.isRaw).toBe(false);
    expect(s.output()).toContain('\u001b[?25h');
    expect(s.instance.isRenderable()).toBe(false);
  });

  it('is idempotent', () => {
    const s = session();
    s.instance.start();
    s.instance.dispose();
    const rawCalls = s.stdin.rawModes.length;
    s.instance.dispose();
    expect(s.stdin.rawModes.length).toBe(rawCalls);
  });

  it('cleans up before terminating on SIGINT', () => {
    const s = session();
    s.instance.start();
    s.signals.emit('SIGINT');
    expect(s.onTerminate).toHaveBeenCalledWith('SIGINT');
    expect(s.stdin.isRaw).toBe(false);
    expect(s.output()).toContain('\u001b[?25h');
  });

  it('cleans up before terminating on SIGTERM', () => {
    const s = session();
    s.instance.start();
    s.signals.emit('SIGTERM');
    expect(s.onTerminate).toHaveBeenCalledWith('SIGTERM');
    expect(s.stdin.isRaw).toBe(false);
  });

  it('removes listeners on dispose', () => {
    const s = session();
    s.instance.start();
    expect(s.signals.listenerCount('SIGINT')).toBe(1);
    s.instance.dispose();
    expect(s.signals.listenerCount('SIGINT')).toBe(0);
    expect(s.signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('disables rendering after a write failure without throwing', () => {
    const fake = streams();
    const instance = new TerminalSession({
      stdin: fake.stdin as unknown as NodeJS.ReadStream,
      stdout: {
        isTTY: true,
        columns: 100,
        rows: 30,
        write: () => {
          throw new Error('EPIPE');
        },
        on: () => undefined,
        removeListener: () => undefined,
      } as unknown as NodeJS.WriteStream,
      env: { TERM: 'xterm', LANG: 'en_US.UTF-8' },
    });
    expect(() => instance.start()).not.toThrow();
    expect(instance.isRenderable()).toBe(false);
  });
});
