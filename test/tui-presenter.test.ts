import { afterEach, describe, expect, it, vi } from 'vitest';
import { TuiPresenter } from '../src/tui/index.js';
import { stripAnsi } from '../src/tui/text.js';
import type { ValidationReport } from '../src/report/index.js';
import { asSignalTarget, createFakeTerminal } from './helpers/fake-terminal.js';

function presenter(
  options: {
    columns?: number;
    rows?: number;
    animation?: boolean;
    inspect?: boolean;
    verbose?: boolean;
    forceAscii?: boolean;
    onTerminate?: (signal: 'SIGINT' | 'SIGTERM') => void;
  } = {}
) {
  const terminal = createFakeTerminal(options.columns ?? 100, options.rows ?? 30);
  const instance = new TuiPresenter({
    stdin: terminal.stdin as unknown as NodeJS.ReadStream,
    stdout: terminal.stdout as unknown as NodeJS.WriteStream,
    env: { TERM: 'xterm-256color', LANG: 'en_US.UTF-8' },
    animation: options.animation ?? false,
    inspect: options.inspect ?? false,
    ...(options.verbose !== undefined ? { verbose: options.verbose } : {}),
    ...(options.forceAscii ? { forceAscii: true } : {}),
    signalTarget: asSignalTarget(terminal.signals),
    ...(options.onTerminate ? { onTerminate: options.onTerminate } : {}),
  });
  return { ...terminal, instance };
}

const CONTRACT = {
  contractFile: 'contacts.v1.contract.yaml',
  specFile: 'src/salesforce/contacts/contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
  fixtureCount: 1,
  hasBody: true,
};

function emitRun(instance: TuiPresenter): void {
  instance.start({ contractFile: 'contacts.v1.contract.yaml' });
  instance.emit({ type: 'run:start', contractFile: 'contacts.v1.contract.yaml' });
  instance.emit({ type: 'contract:loaded', contract: CONTRACT });
  instance.emit({
    type: 'phase:start',
    phase: 'contract',
    detail: ['Reading contacts.v1.contract.yaml'],
  });
  instance.emit({ type: 'phase:success', phase: 'contract', duration: 12 });
  instance.emit({ type: 'phase:start', phase: 'spec' });
  instance.emit({ type: 'phase:success', phase: 'spec', duration: 24 });
  instance.emit({
    type: 'phase:start',
    phase: 'authentication',
    detail: ['Establishing Salesforce JWT Bearer session', 'Waiting for Salesforce OAuth response'],
  });
  instance.emit({ type: 'phase:success', phase: 'authentication', duration: 430 });
  instance.emit({
    type: 'phase:start',
    phase: 'request',
    detail: ['POST /services/apexrest/contacts'],
  });
  instance.emit({ type: 'request:complete', statusCode: 200, responseTime: 142 });
  instance.emit({
    type: 'phase:success',
    phase: 'request',
    duration: 142,
    detail: ['HTTP 200 in 142.00 ms'],
  });
  instance.emit({ type: 'phase:start', phase: 'response-validation' });
  instance.emit({ type: 'phase:success', phase: 'response-validation', duration: 3 });
  instance.emit({ type: 'validation:complete', passed: true, errorCount: 0 });
  instance.emit({ type: 'phase:start', phase: 'report' });
  instance.emit({ type: 'phase:success', phase: 'report', duration: 1 });
}

const VALID_REPORT: ValidationReport = {
  spec_endpoint: '/services/apexrest/contacts',
  endpoint_method: 'POST',
  response_code: 200,
  response_time: 142,
  isValid: true,
  errors: [],
};

const INVALID_REPORT: ValidationReport = {
  ...VALID_REPORT,
  isValid: false,
  errors: [
    {
      field: 'allowances -> 0 -> remainingAllowance',
      category: 'schema',
      message: 'must be number',
      rule: 'type',
      expected: 'number',
      actual: 'string "42"',
    },
  ],
};

afterEach(() => {
  vi.useRealTimers();
});

describe('TuiPresenter lifecycle', () => {
  it('renders the pipeline and final report, then restores the terminal', async () => {
    const s = presenter();
    emitRun(s.instance);
    await s.instance.finish({
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: VALID_REPORT,
    });
    s.instance.dispose();

    const raw = s.output();
    const text = stripAnsi(raw);
    expect(text).toContain('api-lens');
    expect(text).toContain('VALIDATION PIPELINE');
    expect(text).toContain('VALIDATION RESULT');
    expect(text).toContain('CONTRACT VALID');
    expect(text).toContain('ALL CHECKS PASSED');
    expect(raw).toContain('\u001b[?25h');
    expect(s.stdin.isRaw).toBe(false);
  });

  it('renders contract violations with AJV details', async () => {
    const s = presenter();
    emitRun(s.instance);
    s.instance.emit({
      type: 'phase:failure',
      phase: 'response-validation',
      error: '1 schema violation found',
      duration: 4,
    });
    s.instance.emit({ type: 'validation:complete', passed: false, errorCount: 1 });
    await s.instance.finish({
      kind: 'report',
      contractFailure: true,
      exitCode: 1,
      report: INVALID_REPORT,
    });
    s.instance.dispose();

    const text = stripAnsi(s.output());
    expect(text).toContain('CONTRACT VIOLATION');
    expect(text).toContain('allowances[0].remainingAllowance');
    expect(text).toContain('Actual');
    expect(text).toContain('--inspect');
  });

  it('renders tool errors', async () => {
    const s = presenter();
    s.instance.start({ contractFile: 'contract.yaml' });
    s.instance.emit({ type: 'run:start', contractFile: 'contract.yaml' });
    s.instance.emit({ type: 'phase:start', phase: 'authentication' });
    s.instance.emit({
      type: 'phase:failure',
      phase: 'authentication',
      error: 'Authentication failed',
    });
    await s.instance.finish({
      kind: 'error',
      phase: 'authentication',
      message: 'Authentication failed: bad client',
      exitCode: 2,
    });
    s.instance.dispose();

    const text = stripAnsi(s.output());
    expect(text).toContain('VALIDATION COULD NOT COMPLETE');
    expect(text).toContain('Salesforce authentication');
    expect(text).toContain('exit code 2');
  });

  it('is safe to dispose without finish', () => {
    const s = presenter();
    s.instance.start({ contractFile: 'contract.yaml' });
    expect(() => s.instance.dispose()).not.toThrow();
    expect(s.stdin.isRaw).toBe(false);
  });

  it('cleans up on cancellation', () => {
    const onTerminate = vi.fn();
    const s = presenter({ onTerminate });
    s.instance.start({ contractFile: 'contract.yaml' });
    s.signals.emit('SIGINT');
    expect(onTerminate).toHaveBeenCalledWith('SIGINT');
    expect(s.stdin.isRaw).toBe(false);
    expect(s.output()).toContain('\u001b[?25h');
  });
});

describe('TuiPresenter animation', () => {
  it('runs a restrained frame clock and stops it on finish', async () => {
    vi.useFakeTimers();
    const s = presenter({ animation: true });
    s.instance.start({ contractFile: 'contract.yaml' });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    s.instance.emit({ type: 'run:start', contractFile: 'contract.yaml' });
    s.instance.emit({ type: 'phase:start', phase: 'authentication' });
    vi.advanceTimersByTime(300);

    await s.instance.finish({
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: VALID_REPORT,
    });
    expect(vi.getTimerCount()).toBe(0);
    s.instance.dispose();
  });

  it('does not start a timer with --no-animation', () => {
    vi.useFakeTimers();
    const s = presenter({ animation: false });
    s.instance.start({ contractFile: 'contract.yaml' });
    expect(vi.getTimerCount()).toBe(0);
    s.instance.dispose();
  });
});

describe('TuiPresenter resize and help', () => {
  it('re-renders on terminal resize', () => {
    const s = presenter({ columns: 100 });
    s.instance.start({ contractFile: 'contract.yaml' });
    s.instance.emit({ type: 'run:start', contractFile: 'contract.yaml' });
    s.clearOutput();
    s.stdout.columns = 40;
    s.stdout.rows = 20;
    s.stdout.emit('resize');
    const text = stripAnsi(s.output());
    expect(text).toContain('api-lens');
    expect(text).not.toContain('[?] Help');
    s.instance.dispose();
  });

  it('renders ASCII symbols when requested', () => {
    const s = presenter({ forceAscii: true });
    s.instance.start({ contractFile: 'contract.yaml' });
    s.instance.emit({ type: 'run:start', contractFile: 'contract.yaml' });
    s.instance.emit({ type: 'phase:start', phase: 'request' });
    s.instance.dispose();

    const text = stripAnsi(s.output());
    expect(text).toContain('> >');
    expect(text).not.toContain('▸');
    expect(text).not.toContain('›');
  });

  it('toggles help on ?', () => {
    const s = presenter();
    s.instance.start({ contractFile: 'contract.yaml' });
    s.clearOutput();
    s.stdin.emit('keypress', '?', { name: '?' });
    const text = stripAnsi(s.output());
    expect(text).toContain('KEYBOARD');
    expect(text).toContain('Toggle this help');
    s.instance.dispose();
  });
});

describe('TuiPresenter inspection mode', () => {
  it('opens an interactive error browser and closes on q', async () => {
    const s = presenter({ inspect: true });
    emitRun(s.instance);
    s.instance.emit({
      type: 'phase:failure',
      phase: 'response-validation',
      error: '1 schema violation found',
    });
    s.instance.emit({ type: 'validation:complete', passed: false, errorCount: 1 });

    s.clearOutput();
    const finishing = s.instance.finish({
      kind: 'report',
      contractFailure: true,
      exitCode: 1,
      report: INVALID_REPORT,
    });
    await Promise.resolve();
    s.stdin.emit('keypress', 'q', { name: 'q' });
    await finishing;
    s.instance.dispose();

    const text = stripAnsi(s.output());
    expect(text).toContain('VALIDATION ERRORS');
    expect(text).toContain('j/k move');
  });
});

describe('TuiPresenter verbose mode', () => {
  it('renders responseBody when verbose is true', async () => {
    const s = presenter({ verbose: true });
    emitRun(s.instance);
    s.clearOutput();

    await s.instance.finish({
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: VALID_REPORT,
      responseBody: JSON.stringify({ success: true, id: '003XXX', data: { FirstName: 'Arvind' } }),
    });
    s.instance.dispose();

    const text = stripAnsi(s.output());
    expect(text).toContain('RESPONSE BODY');
    expect(text).toContain('    "success": true');
    expect(text).toContain('    "id": "003XXX"');
    expect(text).toContain('      "FirstName": "Arvind"');
  });

  it('omits responseBody when verbose is false', async () => {
    const s = presenter({ verbose: false });
    emitRun(s.instance);
    s.clearOutput();

    await s.instance.finish({
      kind: 'report',
      contractFailure: false,
      exitCode: 0,
      report: VALID_REPORT,
      responseBody: JSON.stringify({ success: true, id: '003XXX' }),
    });
    s.instance.dispose();

    const text = stripAnsi(s.output());
    expect(text).not.toContain('RESPONSE BODY');
    expect(text).not.toContain('"id": "003XXX"');
  });
});
