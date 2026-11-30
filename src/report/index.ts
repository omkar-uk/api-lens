/**
 * report/index.ts
 *
 * Formats and prints the validation report to stdout.
 *
 * Supports:
 * - Human-readable terminal output (default)
 * - Machine-readable JSON output (--json flag)
 */

export interface ValidationError {
  category: 'schema' | 'status' | 'threshold';
  field: string;
  message: string;
  rule?: string;
  expected?: string;
  /**
   * Safe, short description of the value that failed, when available.
   * Optional so existing JSON consumers keep working.
   */
  actual?: string;
}

export interface ValidationReport {
  spec_endpoint: string;
  endpoint_method: string;
  response_code: number;
  response_time: number;
  isValid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
}

/**
 * Prints the report to stdout.
 *
 * When `json` is true: outputs a single JSON object.
 * When `verbose` is true: includes extra detail in readable output.
 */
export function printReport(
  report: ValidationReport,
  options: { json?: boolean; verbose?: boolean; ascii?: boolean }
): void {
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  // Human-readable output
  const statusIcon =
    options.ascii === true ? (report.isValid ? '+' : 'x') : report.isValid ? '✓' : '✗';
  const bullet = options.ascii === true ? '*' : '•';
  const statusLabel = report.isValid ? 'PASS' : 'FAIL';

  console.log('');
  console.log(`  ${statusIcon} ${statusLabel}`);
  console.log(`  Endpoint : ${report.endpoint_method} ${report.spec_endpoint}`);
  console.log(`  Status   : ${report.response_code}`);
  console.log(`  Time     : ${report.response_time.toFixed(2)} ms`);

  if (report.isValid) {
    console.log('  Response matches the OpenAPI contract.');
  } else {
    console.log(`  ${report.errors.length} validation error(s):`);
    for (const err of report.errors) {
      if (options.verbose) {
        const rule = err.rule ? ` [${err.rule}]` : '';
        const expected = err.expected ? ` (expected: ${err.expected})` : '';
        console.log(`    ${bullet} ${err.field}: ${err.message}${rule}${expected}`);
      } else {
        console.log(`    ${bullet} ${err.field}: ${err.message}`);
      }
    }
  }
  if (report.warnings && report.warnings.length > 0) {
    console.log(`  ${report.warnings.length} warning(s):`);
    for (const warning of report.warnings)
      console.log(`    ${bullet} ${warning.field}: ${warning.message}`);
  }
  console.log('');
}
