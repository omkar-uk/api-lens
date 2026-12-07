/**
 * report/index.ts
 *
 * Formats and prints the validation report to stdout.
 *
 * Supports:
 * - Human-readable terminal output (default)
 * - Machine-readable JSON output (--json flag)
 */

import { safeDiagnostic } from './sanitize.js';

export interface ValidationError {
  category: 'schema' | 'status' | 'threshold' | 'metrics';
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

export interface EndpointMetricLimit {
  used: number;
  limit?: number;
  percent?: number;
}

export interface SoqlExecution {
  source: 'fixture' | 'endpoint';
  label?: string;
  query: string;
  executionTimeMs?: number;
  timing: 'client-round-trip' | 'server';
  rows?: number;
  truncated?: boolean;
}

export interface EndpointMetrics {
  status: 'collected' | 'unavailable';
  reason?: string;
  attribution?: 'exact' | 'best-effort' | 'ambiguous';
  serverDurationMs?: number;
  limits?: Partial<
    Record<
      | 'cpuTimeMs'
      | 'soqlQueries'
      | 'queryRows'
      | 'dmlStatements'
      | 'dmlRows'
      | 'heapBytes'
      | 'callouts',
      EndpointMetricLimit
    >
  >;
  apiRequests?: { used: number; limit: number; remaining: number };
  logId?: string;
}

export interface ValidationReport {
  spec_endpoint: string;
  endpoint_method: string;
  response_code: number;
  response_time: number;
  isValid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
  soqlExecutions?: SoqlExecution[];
  metrics?: EndpointMetrics;
  /** Contract file for a named case (optional; absent for single-body contracts). */
  contract?: string;
  /** Case name when a contract defines multiple cases (optional). */
  case?: string;
  /** Where the contract came from, when not a contract file (`salesforce`, `generate`). */
  source?: string;
  /** Stable id of that contract, for example `sf:ApiLens_TestCase__mdt/Get_Contact`. */
  origin?: string;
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
  if (report.origin !== undefined) console.log(`  Origin   : ${safeDiagnostic(report.origin)}`);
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
  if (report.metrics) {
    console.log('  METRICS');
    if (report.metrics.status === 'unavailable') {
      console.log(
        `    Unavailable: ${safeDiagnostic(report.metrics.reason ?? 'metrics could not be collected')}`
      );
    } else {
      const limits = report.metrics.limits;
      printMetric('Server time', report.metrics.serverDurationMs, 'ms');
      printMetric(
        'CPU',
        limits?.cpuTimeMs?.used,
        'ms',
        limits?.cpuTimeMs?.limit,
        limits?.cpuTimeMs?.percent
      );
      printMetric(
        'SOQL',
        limits?.soqlQueries?.used,
        'queries',
        limits?.soqlQueries?.limit,
        limits?.soqlQueries?.percent
      );
      printMetric(
        'DML',
        limits?.dmlStatements?.used,
        'statements',
        limits?.dmlStatements?.limit,
        limits?.dmlStatements?.percent
      );
      printMetric(
        'Heap',
        limits?.heapBytes?.used,
        'bytes',
        limits?.heapBytes?.limit,
        limits?.heapBytes?.percent
      );
      if (report.metrics.apiRequests)
        console.log(
          `    API requests : ${report.metrics.apiRequests.used}/${report.metrics.apiRequests.limit} used, ${report.metrics.apiRequests.remaining} remaining`
        );
      if (report.metrics.attribution && report.metrics.attribution !== 'exact')
        console.log(`    Attribution  : ${report.metrics.attribution}`);
    }
  }
  if (options.verbose && report.soqlExecutions?.length) {
    console.log('  SOQL QUERIES');
    report.soqlExecutions.forEach((execution, index) => {
      const source =
        execution.source === 'fixture'
          ? `fixture${execution.label ? ` ${execution.label}` : ''}`
          : 'endpoint';
      const queryLabel = `${source}${execution.truncated ? ' [truncated]' : ''}`;
      const duration =
        execution.executionTimeMs === undefined
          ? 'time unavailable'
          : `${execution.executionTimeMs.toFixed(2)} ms ${execution.timing === 'server' ? 'server' : 'round-trip'}`;
      const rows = execution.rows === undefined ? '' : `, ${execution.rows} rows`;
      console.log(`    ${index + 1}. ${queryLabel}: ${duration}${rows}`);
      console.log(`       ${safeDiagnostic(execution.query)}`);
    });
  }
  console.log('');
}

function printMetric(
  label: string,
  used: number | undefined,
  unit: string,
  limit?: number,
  percent?: number
): void {
  if (used === undefined) return;
  const suffix =
    limit === undefined
      ? ''
      : ` / ${limit} ${unit}${percent === undefined ? '' : ` (${percent.toFixed(1)}%)`}`;
  console.log(`    ${label.padEnd(14)}: ${used} ${unit}${suffix}`);
}
