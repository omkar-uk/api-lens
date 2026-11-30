import { describe, expect, it } from 'vitest';
import { checkStatus } from '../src/validation/evaluate.js';
import { redactFields } from '../src/report/sanitize.js';
import { renderJUnit } from '../src/report/junit.js';
import { applyFailurePolicy } from '../src/commands/validate-steps.js';
import { ConfigSchema } from '../src/config/schema.js';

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

  it('keeps tool errors failing when their schema category is excluded from failOn', () => {
    const result = applyFailurePolicy(
      {
        valid: false,
        contractFailure: false,
        errors: [{ field: 'body', category: 'schema', message: 'invalid JSON' }],
      },
      ConfigSchema.parse({ schemaVersion: 1, failOn: [] })
    );
    expect(result.valid).toBe(false);
  });

  it('renders report outcomes with exit code 2 as JUnit errors', () => {
    const output = renderJUnit([
      {
        name: 'broken',
        outcome: {
          kind: 'report',
          contractFailure: false,
          exitCode: 2,
          report: {
            spec_endpoint: '/x',
            endpoint_method: 'GET',
            response_code: 200,
            response_time: 1,
            isValid: false,
            errors: [{ field: 'body', category: 'schema', message: 'invalid JSON' }],
            warnings: [],
          },
        },
      },
    ]);
    expect(output).toContain('<error');
    expect(output).not.toContain('<failure');
  });
});
