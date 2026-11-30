import { describe, expect, it } from 'vitest';
import { checkStatus } from '../src/validation/evaluate.js';
import { redactFields } from '../src/report/sanitize.js';
import { renderJUnit } from '../src/report/junit.js';

describe('new validation and reporting behavior', () => {
  it('checks status unions and uses the 2xx wording', () => {
    expect(checkStatus([200, 202], 202)).toBeUndefined();
    expect(checkStatus([200, 202], 201)?.category).toBe('status');
    expect(checkStatus('2xx', 500)?.message).toBe('Expected a 2xx status, got 500');
  });

  it('redacts matching keys at every object depth, case-insensitively', () => {
    expect(redactFields({ email: 'a', nested: [{ EMAIL: 'b' }] }, ['email'])).toEqual({
      email: '[redacted]',
      nested: [{ EMAIL: '[redacted]' }],
    });
  });

  it('escapes XML and strips control characters in JUnit output', () => {
    const output = renderJUnit([
      {
        name: 'a<&',
        outcome: { kind: 'error', phase: null, message: 'bad\u0001 <&', exitCode: 2 },
      },
    ]);
    expect(output).toContain('a&lt;&amp;');
    expect(output).toContain('bad &lt;&amp;');
    expect(output).not.toContain('\u0001');
  });
});
