import { describe, expect, it } from 'vitest';
import {
  ASCII_SYMBOLS,
  UNICODE_SYMBOLS,
  createTheme,
  detectColorLevel,
  detectUnicode,
} from '../src/tui/theme.js';

describe('detectColorLevel', () => {
  it('uses basic colour on a plain TTY', () => {
    expect(detectColorLevel({ env: { TERM: 'xterm' }, isTTY: true })).toBe(1);
  });

  it('detects 256-colour terminals', () => {
    expect(detectColorLevel({ env: { TERM: 'xterm-256color' }, isTTY: true })).toBe(2);
  });

  it('detects true-colour terminals without emitting 24-bit codes', () => {
    expect(detectColorLevel({ env: { COLORTERM: 'truecolor' }, isTTY: true })).toBe(3);
  });

  it('honours NO_COLOR', () => {
    expect(detectColorLevel({ env: { NO_COLOR: '1', TERM: 'xterm-256color' }, isTTY: true })).toBe(
      0
    );
  });

  it('honours FORCE_COLOR', () => {
    expect(detectColorLevel({ env: { FORCE_COLOR: '2' }, isTTY: false })).toBe(2);
  });

  it('lets FORCE_COLOR override NO_COLOR', () => {
    expect(detectColorLevel({ env: { NO_COLOR: '1', FORCE_COLOR: '1' }, isTTY: true })).toBe(1);
  });

  it('lets --no-color win over FORCE_COLOR', () => {
    expect(detectColorLevel({ env: { FORCE_COLOR: '3' }, isTTY: true, disabled: true })).toBe(0);
  });

  it('disables colour for TERM=dumb and non-TTY output', () => {
    expect(detectColorLevel({ env: { TERM: 'dumb' }, isTTY: true })).toBe(0);
    expect(detectColorLevel({ env: { TERM: 'xterm' }, isTTY: false })).toBe(0);
  });
});

describe('detectUnicode', () => {
  it('detects a UTF-8 locale', () => {
    expect(detectUnicode({ env: { LANG: 'en_US.UTF-8' }, platform: 'linux' })).toBe(true);
  });

  it('falls back to ASCII without a UTF-8 locale', () => {
    expect(detectUnicode({ env: { LANG: 'C' }, platform: 'linux' })).toBe(false);
  });

  it('supports an explicit ASCII override', () => {
    expect(
      detectUnicode({ env: { LANG: 'en_US.UTF-8' }, platform: 'linux', forceAscii: true })
    ).toBe(false);
  });
});

describe('createTheme', () => {
  it('emits nothing when colour is disabled', () => {
    const theme = createTheme(0, ASCII_SYMBOLS);
    expect(theme.success('ok')).toBe('ok');
    expect(theme.activeRow('row')).toBe('row');
    expect(theme.method('POST')).toBe('POST');
    expect(theme.bold('x')).toBe('x');
  });

  it('uses only 256-colour or basic codes, never 24-bit colour', () => {
    const theme = createTheme(2);
    const output = [
      theme.identity('x'),
      theme.primary('x'),
      theme.success('x'),
      theme.failure('x'),
      theme.schema('x'),
      theme.method('GET'),
      theme.status(500),
      theme.activeRow('x'),
    ].join('');
    expect(output).toContain('\u001b[38;5;');
    expect(output).not.toContain('38;2;');
    expect(output).not.toContain('48;2;');
  });

  it('gives HTTP methods distinct semantic colours', () => {
    const theme = createTheme(2);
    const get = theme.method('GET');
    const post = theme.method('POST');
    const put = theme.method('PUT');
    const del = theme.method('DELETE');
    expect(new Set([get, post, put, del]).size).toBe(4);
  });

  it('colours status codes by class', () => {
    const theme = createTheme(2);
    expect(theme.status(200)).toContain('38;5;114');
    expect(theme.status(302)).toContain('38;5;75');
    expect(theme.status(404)).toContain('38;5;221');
    expect(theme.status(500)).toContain('38;5;203');
  });

  it('provides Unicode and ASCII symbol sets', () => {
    expect(UNICODE_SYMBOLS.success).toBe('✓');
    expect(ASCII_SYMBOLS.success).toBe('+');
    expect(ASCII_SYMBOLS.spinner.length).toBeGreaterThan(0);
  });
});
