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
  const failed = outcomes.filter(({ outcome }) => outcome.kind === 'report' && outcome.exitCode === 1).length;
  const errors = outcomes.filter(({ outcome }) => outcome.kind === 'error' || outcome.exitCode === 2).length;
  const skipped = outcomes.filter(({ outcome }) => outcome.kind === 'skipped').length;
  const warnings = outcomes.reduce(
    (total, { outcome }) => total + (outcome.kind === 'report' ? outcome.report.warnings.length : 0),
    0
  );
  const generatedAt = metadata.generatedAt.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  const rows = outcomes.map(({ name, outcome }) => {
    const report = outcome.kind === 'report' ? outcome.report : undefined;
    const endpoint = report ? `${report.endpoint_method} ${report.spec_endpoint}` : '—';
    const status = report ? String(report.response_code) : '—';
    const responseTime = report ? `${report.response_time.toFixed(2)} ms` : '—';
    return `| ${cell(name)} | ${cell(endpoint)} | ${status} | ${responseTime} | ${result(outcome)} | ${details(outcome)} |`;
  });

  return [
    '# API Lens Validation Report',
    '',
    `Generated: ${generatedAt}  `,
    `API Lens version: ${metadata.version}`,
    '',
    '## Summary',
    '',
    '| Total | Passed | Failed | Errors | Warnings | Skipped |',
    '| ---: | ---: | ---: | ---: | ---: | ---: |',
    `| ${outcomes.length} | ${passed} | ${failed} | ${errors} | ${warnings} | ${skipped} |`,
    '',
    '## Validation Details',
    '',
    '| Contract | Endpoint | HTTP Status | Response Time | Result | Errors / Warnings |',
    '| --- | --- | ---: | ---: | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}
