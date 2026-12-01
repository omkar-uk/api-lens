import type { RunOutcome } from '../validation/events.js';

export interface MarkdownReportMetadata {
  generatedAt: Date;
  version: string;
}

function cell(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function result(outcome: RunOutcome): string {
  if (outcome.kind === 'skipped') return '⏭️ Skipped';
  if (outcome.kind === 'error') return '❌ Error';
  if (outcome.exitCode === 2) return '❌ Error';
  return outcome.report.isValid ? '✅ Passed' : '❌ Failed';
}

function details(outcome: RunOutcome): string {
  if (outcome.kind === 'skipped') return cell(outcome.reason);
  if (outcome.kind === 'error') return cell(outcome.message);
  const messages = [...outcome.report.errors, ...outcome.report.warnings].map(
    (item) => `${item.field}: ${item.message}`
  );
  if (outcome.exitCode === 2 && messages.length === 0) messages.push('Validation tool error');
  return cell(messages.join('; ') || '—');
}

export function renderMarkdown(
  outcomes: readonly { name: string; outcome: RunOutcome }[],
  metadata: MarkdownReportMetadata
): string {
  const passed = outcomes.filter(
    ({ outcome }) => outcome.kind === 'report' && outcome.exitCode === 0
  ).length;
  const failed = outcomes.filter(
    ({ outcome }) => outcome.kind === 'report' && outcome.exitCode === 1
  ).length;
  const errors = outcomes.filter(
    ({ outcome }) => outcome.kind === 'error' || outcome.exitCode === 2
  ).length;
  const skipped = outcomes.filter(({ outcome }) => outcome.kind === 'skipped').length;
  const warnings = outcomes.reduce(
    (total, { outcome }) =>
      total + (outcome.kind === 'report' ? outcome.report.warnings.length : 0),
    0
  );
  const hasMetrics = outcomes.some(
    ({ outcome }) => outcome.kind === 'report' && outcome.report.metrics !== undefined
  );
  const soqlDetails = outcomes.flatMap(({ name, outcome }) =>
    outcome.kind === 'report'
      ? (outcome.report.soqlExecutions ?? []).map((execution, index) => ({
          name,
          index: index + 1,
          execution,
        }))
      : []
  );
  const generatedAt = metadata.generatedAt
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC');
  const rows = outcomes.map(({ name, outcome }) => {
    const report = outcome.kind === 'report' ? outcome.report : undefined;
    const endpoint = report ? `${report.endpoint_method} ${report.spec_endpoint}` : '—';
    const status = report ? String(report.response_code) : '—';
    const responseTime = report ? `${report.response_time.toFixed(2)} ms` : '—';
    const metricCells = hasMetrics
      ? [
          metricCell(report?.metrics, 'cpuTimeMs', 'unavailable'),
          metricCell(report?.metrics, 'soqlQueries', 'unavailable'),
          metricCell(report?.metrics, 'dmlStatements', 'unavailable'),
          metricCell(report?.metrics, 'heapBytes', 'unavailable'),
        ]
      : [];
    return `| ${cell(name)} | ${cell(endpoint)} | ${status} | ${responseTime} | ${metricCells.map(cell).join(' | ')}${hasMetrics ? ' | ' : ''}${result(outcome)} | ${details(outcome)} |`;
  });

  return [
    '# API Lens Validation Report',
    '',
    '## Summary',
    '',
    '| Total | Passed | Failed | Errors | Warnings | Skipped |',
    '| ---: | ---: | ---: | ---: | ---: | ---: |',
    `| ${outcomes.length} | ${passed} | ${failed} | ${errors} | ${warnings} | ${skipped} |`,
    '',
    '## Validation Details',
    '',
    hasMetrics
      ? '| Contract | Endpoint | HTTP Status | Response Time | CPU | SOQL | DML | Heap | Result | Errors / Warnings |'
      : '| Contract | Endpoint | HTTP Status | Response Time | Result | Errors / Warnings |',
    hasMetrics
      ? '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |'
      : '| --- | --- | ---: | ---: | --- | --- |',
    ...rows,
    '',
    ...(soqlDetails.length > 0
      ? [
          '## Verbose SOQL Details',
          '',
          '| Contract | # | Source | Time | Rows | Query |',
          '| --- | ---: | --- | ---: | ---: | --- |',
          ...soqlDetails.map(({ name, index, execution }) => {
            const source =
              execution.source === 'fixture'
                ? `fixture${execution.label ? `: ${execution.label}` : ''}`
                : 'endpoint';
            const sourceLabel = `${source}${execution.truncated ? ' (truncated)' : ''}`;
            const timing =
              execution.executionTimeMs === undefined
                ? 'unavailable'
                : `${execution.executionTimeMs.toFixed(2)} ms (${execution.timing === 'server' ? 'server' : 'round-trip'})`;
            return `| ${cell(name)} | ${index} | ${cell(sourceLabel)} | ${timing} | ${execution.rows === undefined ? '—' : execution.rows} | ${cell(execution.query)} |`;
          }),
          '',
        ]
      : []),
    '---',
    '',
    `Generated: ${generatedAt}  `,
    `API Lens version: ${metadata.version}`,
  ].join('\n');
}

function metricCell(
  metrics: import('./index.js').EndpointMetrics | undefined,
  key: 'cpuTimeMs' | 'soqlQueries' | 'dmlStatements' | 'heapBytes',
  unavailable: string
): string {
  if (!metrics) return '—';
  if (metrics.status === 'unavailable') return key === 'cpuTimeMs' ? unavailable : '—';
  const value = metrics.limits?.[key];
  if (!value) return '—';
  return value.limit === undefined ? String(value.used) : `${value.used} / ${value.limit}`;
}
