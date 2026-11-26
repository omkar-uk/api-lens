import { describe, expect, it } from 'vitest';
import {
  alignRight,
  describeValue,
  formatDuration,
  padEndVisible,
  prettyFieldPath,
  sanitizeUntrusted,
  stripAnsi,
  truncate,
  truncateMiddle,
  visibleWidth,
  wrapText,
} from '../src/tui/text.js';

describe('text measurement', () => {
  it('ignores ANSI sequences when measuring width', () => {
    expect(visibleWidth('\u001b[31mred\u001b[39m')).toBe(3);
  });

  it('counts wide CJK characters as two cells', () => {
    expect(visibleWidth('界')).toBe(2);
    expect(visibleWidth('a界b')).toBe(4);
  });

  it('treats combining marks as zero-width', () => {
    expect(visibleWidth('e\u0301')).toBe(1);
  });

  it('handles emoji as wide', () => {
    expect(visibleWidth('🚀')).toBe(2);
  });
});

describe('truncate', () => {
  it('leaves short text untouched', () => {
    expect(truncate('hello', 10)).toBe('hello');
  });

  it('adds an ellipsis and respects the cell budget', () => {
    const result = truncate('abcdefghij', 6);
    expect(stripAnsi(result)).toBe('abcde…');
    expect(visibleWidth(result)).toBeLessThanOrEqual(6);
  });

  it('preserves ANSI sequences and resets them', () => {
    const result = truncate('\u001b[32mabcdefghij\u001b[39m', 5);
    expect(visibleWidth(result)).toBeLessThanOrEqual(5);
    expect(result).toContain('\u001b[0m');
  });

  it('does not split a wide character', () => {
    const result = truncate('界界界', 4);
    expect(visibleWidth(result)).toBeLessThanOrEqual(4);
  });
});

describe('truncateMiddle', () => {
  it('keeps both ends of a path', () => {
    const result = truncateMiddle('/services/apexrest/a-very-long-contacts-endpoint', 20);
    expect(result.startsWith('/serv')).toBe(true);
    expect(result.endsWith('endpoint')).toBe(true);
    expect(visibleWidth(result)).toBeLessThanOrEqual(20);
  });
});

describe('wrapText', () => {
  it('wraps at word boundaries', () => {
    expect(wrapText('hello world again', 11)).toEqual(['hello world', 'again']);
  });

  it('splits long unbroken tokens', () => {
    expect(wrapText('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
  });

  it('preserves explicit newlines', () => {
    expect(wrapText('a\nb', 10)).toEqual(['a', 'b']);
  });
});

describe('layout helpers', () => {
  it('pads to an exact visible width', () => {
    expect(visibleWidth(padEndVisible('\u001b[31mabc\u001b[39m', 6))).toBe(6);
  });

  it('aligns right text', () => {
    expect(stripAnsi(alignRight('left', 'right', 20))).toBe('left           right');
  });

  it('drops the right hint when it does not fit', () => {
    expect(stripAnsi(alignRight('long value', 'help', 8))).toBe('long va…');
  });
});

describe('formatting', () => {
  it('formats durations without inventing precision', () => {
    expect(formatDuration(undefined)).toBe('');
    expect(formatDuration(0.4)).toBe('<1 ms');
    expect(formatDuration(12.4)).toBe('12 ms');
    expect(formatDuration(1420)).toBe('1.42 s');
  });

  it('converts validator paths to bracket notation', () => {
    expect(prettyFieldPath('allowances -> 0 -> remainingAllowance')).toBe(
      'allowances[0].remainingAllowance'
    );
    expect(prettyFieldPath('root')).toBe('root');
  });

  it('describes scalar values', () => {
    expect(describeValue('hello')).toBe('string "hello"');
    expect(describeValue(42)).toBe('number 42');
    expect(describeValue([1, 2])).toBe('array');
  });

  it('strips control characters from untrusted text', () => {
    expect(sanitizeUntrusted('safe\u001b[31mred')).toBe('safered');
  });
});
