import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { SignalTarget } from '../../src/tui/signals.js';

export class FakeStdin extends PassThrough {
  isTTY = true;
  isRaw = false;
  rawModes: boolean[] = [];

  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
    this.isRaw = mode;
  }
}

export class FakeStdout extends PassThrough {
  isTTY = true;
  columns = 100;
  rows = 30;
}

export interface FakeTerminal {
  stdin: FakeStdin;
  stdout: FakeStdout;
  signals: EventEmitter;
  output(): string;
  clearOutput(): void;
}

export function createFakeTerminal(columns = 100, rows = 30): FakeTerminal {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  stdout.columns = columns;
  stdout.rows = rows;
  const chunks: string[] = [];
  stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
  return {
    stdin,
    stdout,
    signals: new EventEmitter(),
    output: () => chunks.join(''),
    clearOutput: () => {
      chunks.length = 0;
    },
  };
}

export function asSignalTarget(emitter: EventEmitter): SignalTarget {
  return emitter as unknown as SignalTarget;
}
