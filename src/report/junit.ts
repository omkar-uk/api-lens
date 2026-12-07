import type { RunOutcome } from '../validation/events.js';

function xml(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  );
}

function metricsProperties(outcome: Extract<RunOutcome, { kind: 'report' }>): string {
  const metrics = outcome.report.metrics;
  const origin: Array<[string, string | undefined]> = [
    ['source', outcome.report.source],
    ['origin', outcome.report.origin],
  ];
  if (!metrics && !outcome.report.soqlExecutions?.length && outcome.report.origin === undefined)
    return '';
  const values: Array<[string, string | undefined]> = metrics
    ? [
        ['metrics.status', metrics.status],
        ['metrics.reason', metrics.reason],
        ['metrics.attribution', metrics.attribution],
        ['metrics.serverDurationMs', metrics.serverDurationMs?.toString()],
        ['metrics.cpuTimeMs.used', metrics.limits?.cpuTimeMs?.used.toString()],
        ['metrics.cpuTimeMs.limit', metrics.limits?.cpuTimeMs?.limit?.toString()],
        ['metrics.cpuTimeMs.percent', metrics.limits?.cpuTimeMs?.percent?.toString()],
        ['metrics.soqlQueries.used', metrics.limits?.soqlQueries?.used.toString()],
        ['metrics.soqlQueries.limit', metrics.limits?.soqlQueries?.limit?.toString()],
        ['metrics.soqlQueries.percent', metrics.limits?.soqlQueries?.percent?.toString()],
        ['metrics.dmlStatements.used', metrics.limits?.dmlStatements?.used.toString()],
        ['metrics.dmlStatements.limit', metrics.limits?.dmlStatements?.limit?.toString()],
        ['metrics.dmlStatements.percent', metrics.limits?.dmlStatements?.percent?.toString()],
        ['metrics.heapBytes.used', metrics.limits?.heapBytes?.used.toString()],
        ['metrics.heapBytes.limit', metrics.limits?.heapBytes?.limit?.toString()],
        ['metrics.heapBytes.percent', metrics.limits?.heapBytes?.percent?.toString()],
        ['metrics.apiRequests.used', metrics.apiRequests?.used.toString()],
        ['metrics.apiRequests.limit', metrics.apiRequests?.limit.toString()],
        ['metrics.apiRequests.remaining', metrics.apiRequests?.remaining?.toString()],
        ['metrics.logId', metrics.logId],
      ]
    : [];
  values.unshift(...origin);
  outcome.report.soqlExecutions?.forEach((execution, index) => {
    const prefix = `soqlExecutions.${index + 1}`;
    values.push(
      [`${prefix}.source`, execution.source],
      [`${prefix}.label`, execution.label],
      [`${prefix}.query`, execution.query],
      [`${prefix}.executionTimeMs`, execution.executionTimeMs?.toString()],
      [`${prefix}.timing`, execution.timing],
      [`${prefix}.rows`, execution.rows?.toString()],
      [`${prefix}.truncated`, execution.truncated?.toString()]
    );
  });
  const properties = values
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([name, value]) => `<property name="${xml(name)}" value="${xml(value)}"/>`)
    .join('');
  return properties ? `<properties>${properties}</properties>` : '';
}

function metricsSystemOut(outcome: Extract<RunOutcome, { kind: 'report' }>): string {
  const warnings = outcome.report.warnings.filter(
    (warning) => warning.category === 'metrics' || warning.field.startsWith('metrics.')
  );
  if (warnings.length === 0) return '';
  return `<system-out>${xml(warnings.map((warning) => `${warning.field}: ${warning.message}`).join('\n'))}</system-out>`;
}

export interface JUnitOutcome {
  name: string;
  outcome: RunOutcome;
  /** Contract file, used as `classname` for named cases. */
  contract?: string;
  /** Case name, used as the testcase `name` for named cases. */
  case?: string;
}

export function renderJUnit(outcomes: readonly JUnitOutcome[]): string {
  const failures = outcomes.filter(({ outcome }) => outcome.exitCode === 1).length;
  const errors = outcomes.filter(({ outcome }) => outcome.exitCode === 2).length;
  const skipped = outcomes.filter(({ outcome }) => outcome.kind === 'skipped').length;
  const cases = outcomes
    .map((item) => {
      const { name, outcome, contract, case: caseName } = item;
      const time = outcome.kind === 'report' ? outcome.report.response_time / 1000 : 0;
      let content = '';
      if (outcome.kind === 'error')
        content = `<error message="${xml(outcome.message)}">${xml(outcome.message)}</error>`;
      else if (outcome.kind === 'skipped') content = `<skipped message="${xml(outcome.reason)}"/>`;
      else if (outcome.exitCode === 2) {
        const message = outcome.report.errors[0]?.message ?? 'Validation tool error';
        content = `<error message="${xml(message)}">${xml(message)}</error>`;
      } else if (!outcome.report.isValid)
        content = outcome.report.errors
          .map(
            (error) =>
              `<failure message="${xml(error.message)}" type="${xml(error.category ?? 'schema')}">${xml(`${error.field}: ${error.message}`)}</failure>`
          )
          .join('');
      if (outcome.kind === 'report')
        content = `${metricsProperties(outcome)}${content}${metricsSystemOut(outcome)}`;
      const attributes =
        caseName !== undefined
          ? `name="${xml(caseName)}" classname="${xml(contract ?? name)}"`
          : `name="${xml(name)}"`;
      return `<testcase ${attributes} time="${time.toFixed(3)}">${content}</testcase>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites><testsuite tests="${outcomes.length}" failures="${failures}" errors="${errors}" skipped="${skipped}">${cases}</testsuite></testsuites>\n`;
}
