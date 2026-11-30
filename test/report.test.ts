/**
 * test/report.test.ts
 *
 * Tests for src/report/index.ts
 *
 * Covers:
 * - JSON output mode
 * - Human-readable output (pass and fail)
 * - Verbose mode includes error details
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { printReport } from '../src/report/index.js';
import type { ValidationReport } from '../src/report/index.js';

const VALID_REPORT: ValidationReport = {
  spec_endpoint: '/services/apexrest/contacts',
  endpoint_method: 'POST',
  response_code: 200,
  response_time: 142.5,
  isValid: true,
  errors: [],
  warnings: [],
};

const INVALID_REPORT: ValidationReport = {
  spec_endpoint: '/services/apexrest/contacts',
  endpoint_method: 'POST',
  response_code: 200,
  response_time: 95.3,
  isValid: false,
  errors: [
    {
      field: 'name',
      category: 'schema',
      message: "must have required property 'name'",
      rule: 'required',
    },
    {
      field: 'age',
      category: 'schema',
      message: 'must be number',
      rule: 'type',
      expected: 'number',
    },
  ],
  warnings: [],
};

describe('printReport', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it('outputs valid JSON when json:true and report is valid', () => {
    printReport(VALID_REPORT, { json: true });

    expect(consoleSpy).toHaveBeenCalledOnce();
    const output = consoleSpy.mock.calls[0]?.[0] as string;
    const parsed = JSON.parse(output) as ValidationReport;
    expect(parsed.isValid).toBe(true);
    expect(parsed.spec_endpoint).toBe('/services/apexrest/contacts');
    expect(parsed.errors).toHaveLength(0);
  });

  it('outputs valid JSON when json:true and report has errors', () => {
    printReport(INVALID_REPORT, { json: true });

    const output = consoleSpy.mock.calls[0]?.[0] as string;
    const parsed = JSON.parse(output) as ValidationReport;
    expect(parsed.isValid).toBe(false);
    expect(parsed.errors).toHaveLength(2);
  });

  it('prints human-readable PASS output for valid reports', () => {
    printReport(VALID_REPORT, {});

    const allOutput = consoleSpy.mock.calls.flat().join('\n');
    expect(allOutput).toContain('PASS');
    expect(allOutput).toContain('200');
    expect(allOutput).toContain('POST');
  });

  it('prints human-readable FAIL output for invalid reports', () => {
    printReport(INVALID_REPORT, {});

    const allOutput = consoleSpy.mock.calls.flat().join('\n');
    expect(allOutput).toContain('FAIL');
    expect(allOutput).toContain('2 validation error(s)');
    expect(allOutput).toContain("must have required property 'name'");
  });

  it('includes rule and expected type in verbose mode', () => {
    printReport(INVALID_REPORT, { verbose: true });

    const allOutput = consoleSpy.mock.calls.flat().join('\n');
    expect(allOutput).toContain('[type]');
    expect(allOutput).toContain('expected: number');
  });

  it('does not include rule details in non-verbose mode', () => {
    printReport(INVALID_REPORT, { verbose: false });

    const allOutput = consoleSpy.mock.calls.flat().join('\n');
    expect(allOutput).not.toContain('[type]');
  });

  it('uses portable ASCII markers when requested', () => {
    printReport(INVALID_REPORT, { ascii: true });

    const allOutput = consoleSpy.mock.calls.flat().join('\n');
    expect(allOutput).toContain('x FAIL');
    expect(allOutput).toContain('* name');
    expect(allOutput).not.toContain('✗');
    expect(allOutput).not.toContain('•');
  });
});
