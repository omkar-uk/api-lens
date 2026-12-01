/**
 * components/result-panel.ts — the final, scrollback-safe report.
 */

import { STATUS_CODES } from 'node:http';
import type { RunOutcome } from '../../validation/events.js';
import { phaseLabel } from '../../validation/events.js';
import { safeDiagnostic } from '../../report/sanitize.js';
import type { EndpointMetricLimit, EndpointMetrics, SoqlExecution } from '../../report/index.js';
import {
  GUTTER,
  sectionHeading,
  truncateFor,
  truncateMiddleFor,
  type ViewContext,
} from '../layout.js';
import { padEndVisible, sanitizeUntrusted, visibleWidth, wrapText } from '../text.js';
import type { Theme } from '../theme.js';
import { renderValidationErrors } from './error-list.js';

function metric(
  context: ViewContext,
  label: string,
  value: string,
  style: (text: string) => string
): string {
  const labelWidth = 16;
  const available = Math.max(6, context.width - GUTTER.length - labelWidth);
  return (
    GUTTER +
    padEndVisible(context.theme.muted(label), labelWidth) +
    style(truncateMiddleFor(context, value, available))
  );
}

function statusText(statusCode: number): string {
  const reason = STATUS_CODES[statusCode];
  return reason ? `${statusCode} ${reason}` : String(statusCode);
}

function summaryBlock(
  context: ViewContext,
  title: string,
  detail: string,
  style: (text: string) => string
): string[] {
  const { theme } = context;
  const titleLine = `${GUTTER}${style(title)}`;
  const detailLine = `${GUTTER}${theme.muted(detail)}`;
  return [
    theme.summaryBlock(padEndVisible(truncateFor(context, titleLine), context.width)),
    theme.summaryBlock(padEndVisible(truncateFor(context, detailLine), context.width)),
  ];
}

function renderReportOutcome(
  outcome: Extract<RunOutcome, { kind: 'report' }>,
  context: ViewContext
): string[] {
  const { theme } = context;
  const report = outcome.report;
  const toolError = outcome.exitCode === 2;
  const passed = report.isValid && !toolError;
  const lines: string[] = [sectionHeading(context, 'Validation result'), ''];

  if (passed) {
    lines.push(`${GUTTER}${theme.success(`${theme.symbols.success} CONTRACT VALID`)}`);
  } else if (toolError) {
    lines.push(`${GUTTER}${theme.failure(`${theme.symbols.failure} VALIDATION ERROR`)}`);
  } else {
    lines.push(`${GUTTER}${theme.failure(`${theme.symbols.failure} CONTRACT VIOLATION`)}`);
  }

  lines.push('');
  lines.push(metric(context, 'Endpoint', sanitizeUntrusted(report.spec_endpoint), theme.info));
  const method = sanitizeUntrusted(report.endpoint_method);
  lines.push(metric(context, 'Method', method, (text) => theme.method(method, text)));
  lines.push(
    metric(context, 'HTTP Status', statusText(report.response_code), (text) =>
      theme.status(report.response_code, text)
    )
  );
  lines.push(
    metric(context, 'Response Time', `${report.response_time.toFixed(2)} ms`, theme.secondary)
  );
  lines.push(
    metric(
      context,
      'Schema Check',
      passed ? 'PASSED' : toolError ? 'ERROR' : 'FAILED',
      passed ? theme.success : toolError ? theme.warning : theme.failure
    )
  );

  const separator = theme.symbols.pending;

  lines.push('');
  if (passed) {
    lines.push(
      ...summaryBlock(
        context,
        'ALL CHECKS PASSED',
        `1 endpoint validated ${separator} 0 schema violations`,
        theme.success
      )
    );
  } else if (toolError) {
    lines.push(
      ...summaryBlock(
        context,
        'VALIDATION INCOMPLETE',
        'The response could not be checked against the contract',
        theme.warning
      )
    );
  } else {
    const count = report.errors.length;
    lines.push(
      ...summaryBlock(
        context,
        'CONTRACT VIOLATION',
        `1 endpoint checked ${separator} ${count} schema ${count === 1 ? 'violation' : 'violations'}`,
        theme.failure
      )
    );
  }

  if (!passed && report.errors.length > 0) {
    lines.push('');
    lines.push(...renderValidationErrors(report.errors, context));
  } else if (!passed) {
    lines.push('');
    lines.push(`${GUTTER}${theme.muted('No validation details were produced.')}`);
  }
  if (report.warnings && report.warnings.length > 0) {
    lines.push('');
    lines.push(`${GUTTER}${theme.warning(`${report.warnings.length} warning(s)`)}`);
    lines.push(...renderValidationErrors(report.warnings, context));
  }

  if (report.metrics) {
    lines.push('');
    lines.push(sectionHeading(context, 'Metrics'));
    lines.push(...renderMetrics(report.metrics, context));
  }

  if (context.verbose && report.soqlExecutions?.length) {
    lines.push('');
    lines.push(sectionHeading(context, 'SOQL queries'));
    lines.push(...renderSoqlExecutions(report.soqlExecutions, context));
  }

  if (context.verbose) {
    if (outcome.requestBody !== undefined) {
      lines.push('');
      lines.push(
        ...renderBodySection(context, 'Request body', JSON.stringify(outcome.requestBody, null, 2))
      );
    }
    if (outcome.responseBody !== undefined) {
      lines.push('');
      lines.push(...renderResponseBodySection(context, outcome.responseBody));
    }
  }

  return lines;
}

function formatLimit(value: EndpointMetricLimit | undefined, unit: string): string | undefined {
  if (!value) return undefined;
  const used = `${value.used.toLocaleString()} ${unit}`;
  if (value.limit === undefined) return used;
  const percent = value.percent === undefined ? '' : ` (${value.percent.toFixed(1)}%)`;
  return `${used} / ${value.limit.toLocaleString()} ${unit}${percent}`;
}

function renderMetrics(metrics: EndpointMetrics, context: ViewContext): string[] {
  if (metrics.status === 'unavailable')
    return wrapText(
      `Unavailable: ${sanitizeUntrusted(metrics.reason ?? 'metrics could not be collected')}`,
      Math.max(12, context.width - GUTTER.length)
    ).map((line) => `${GUTTER}${context.theme.warning(line)}`);

  const rows: Array<[string, string | undefined]> = [
    [
      'Server time',
      metrics.serverDurationMs === undefined
        ? undefined
        : `${metrics.serverDurationMs.toFixed(0)} ms`,
    ],
    ['CPU', formatLimit(metrics.limits?.cpuTimeMs, 'ms')],
    ['SOQL', formatLimit(metrics.limits?.soqlQueries, 'queries')],
    ['DML', formatLimit(metrics.limits?.dmlStatements, 'statements')],
    ['Heap', formatLimit(metrics.limits?.heapBytes, 'bytes')],
    [
      'API requests',
      metrics.apiRequests
        ? `${metrics.apiRequests.used}/${metrics.apiRequests.limit} used, ${metrics.apiRequests.remaining} remaining`
        : undefined,
    ],
  ];
  const lines: string[] = [];
  for (const [label, value] of rows)
    if (value !== undefined) lines.push(metric(context, label, value, context.theme.secondary));
  if (metrics.attribution && metrics.attribution !== 'exact')
    lines.push(metric(context, 'Attribution', metrics.attribution, context.theme.warning));
  return lines;
}

function renderSoqlExecutions(
  executions: readonly SoqlExecution[],
  context: ViewContext
): string[] {
  const maxWidth = Math.max(12, context.width - GUTTER.length);
  const lines: string[] = [];
  executions.forEach((execution, index) => {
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
    const heading = `${index + 1}. ${queryLabel}: ${duration}${rows}`;
    lines.push(
      ...wrapText(heading, maxWidth).map((line) => `${GUTTER}${context.theme.secondary(line)}`)
    );
    lines.push(
      ...wrapText(sanitizeUntrusted(execution.query), Math.max(12, maxWidth - 2)).map(
        (line) => `${GUTTER}  ${context.theme.muted(line)}`
      )
    );
  });
  return lines;
}

function renderResponseBodySection(context: ViewContext, rawBody: string): string[] {
  if (!rawBody.trim()) {
    return [
      sectionHeading(context, 'Response body'),
      '',
      `${GUTTER}${context.theme.muted('(empty)')}`,
    ];
  }
  let formatted = rawBody;
  try {
    formatted = JSON.stringify(JSON.parse(rawBody), null, 2);
  } catch {
    // Keep raw text when the response is not JSON.
  }
  return renderBodySection(context, 'Response body', formatted);
}

function renderBodySection(context: ViewContext, title: string, text: string): string[] {
  const { theme } = context;
  const maxLineWidth = Math.max(12, context.width - GUTTER.length);
  const safe = sanitizeUntrusted(text);
  const wrapped = wrapPreservingIndent(safe, maxLineWidth);
  const lines: string[] = [sectionHeading(context, title), ''];
  for (const line of wrapped) {
    lines.push(`${GUTTER}${styleBodyLine(line, theme)}`);
  }
  return lines;
}

function wrapPreservingIndent(text: string, maxWidth: number): string[] {
  const result: string[] = [];
  for (const rawLine of text.split('\n')) {
    if (rawLine.length === 0) {
      result.push('');
      continue;
    }
    const match = /^( *)(.*)$/.exec(rawLine);
    const indent = match?.[1] ?? '';
    const content = match?.[2] ?? rawLine;
    if (!content) {
      result.push('');
      continue;
    }
    const contentWidth = Math.max(12, maxWidth - indent.length);
    const parts = wrapText(content, contentWidth);
    for (const part of parts) {
      result.push(`${indent}${part}`);
    }
  }
  return result;
}

function styleBodyLine(line: string, theme: Theme): string {
  const keyMatch = /^(\s*)("(?:[^"\\]|\\.)+")(\s*:\s*)(.*)$/.exec(line);
  if (keyMatch) {
    const [, indent = '', key = '', sep = ': ', value = ''] = keyMatch;
    return `${indent}${theme.info(key)}${theme.muted(sep)}${styleJsonValue(value, theme)}`;
  }
  const trimmed = line.trim();
  if (
    trimmed === '{' ||
    trimmed === '}' ||
    trimmed === '[' ||
    trimmed === ']' ||
    trimmed === '},' ||
    trimmed === '],'
  ) {
    return theme.muted(line);
  }
  return theme.secondary(line);
}

function styleJsonValue(value: string, theme: Theme): string {
  const commaMatch = /^(.*?)(,?)$/.exec(value);
  const core = commaMatch?.[1] ?? value;
  const comma = commaMatch?.[2] ?? '';
  const suffix = comma ? theme.muted(comma) : '';

  if (core.startsWith('"') && core.endsWith('"')) {
    return `${theme.primary(core)}${suffix}`;
  }
  if (core === 'true' || core === 'false' || core === 'null' || /^-?\d+(\.\d+)?$/.test(core)) {
    return `${theme.warning(core)}${suffix}`;
  }
  if (core === '{' || core === '[' || core === '{}' || core === '[]') {
    return `${theme.muted(core)}${suffix}`;
  }
  return `${theme.secondary(core)}${suffix}`;
}

function renderErrorOutcome(
  outcome: Extract<RunOutcome, { kind: 'error' }>,
  context: ViewContext
): string[] {
  const { theme } = context;
  const message = safeDiagnostic(outcome.message).replace(/\s+/g, ' ').trim();
  const lines: string[] = [sectionHeading(context, 'Validation result'), ''];
  lines.push(`${GUTTER}${theme.failure(`${theme.symbols.failure} VALIDATION COULD NOT COMPLETE`)}`);
  lines.push('');

  if (outcome.phase) {
    lines.push(metric(context, 'Phase', phaseLabel(outcome.phase), theme.secondary));
  }

  const prefix = `${GUTTER}${padEndVisible(theme.muted('Error'), 16)}`;
  const width = Math.max(8, context.width - visibleWidth(prefix));
  const wrapped = wrapText(message, width);
  wrapped.forEach((part, index) => {
    lines.push(
      index === 0
        ? `${prefix}${theme.failure(part)}`
        : `${' '.repeat(visibleWidth(prefix))}${theme.failure(part)}`
    );
  });

  lines.push('');
  lines.push(
    ...summaryBlock(
      context,
      'VALIDATION ABORTED',
      `Tool error ${theme.symbols.pending} exit code ${outcome.exitCode}`,
      theme.failure
    )
  );
  return lines;
}

export function renderResultPanel(outcome: RunOutcome, context: ViewContext): string[] {
  if (outcome.kind === 'report') return renderReportOutcome(outcome, context);
  if (outcome.kind === 'skipped')
    return [`${GUTTER}${context.theme.muted(`SKIPPED: ${outcome.reason}`)}`];
  return renderErrorOutcome(outcome, context);
}

/** Static one-line hint used after the final report when inspection is off. */
export function renderInspectHint(context: ViewContext, errorCount: number): string[] {
  if (errorCount === 0) return [];
  const { theme } = context;
  return [
    '',
    `${GUTTER}${theme.muted(`${errorCount} ${errorCount === 1 ? 'error' : 'errors'} ${theme.symbols.pending} rerun with `)}${theme.accent('--inspect')}${theme.muted(' to browse interactively')}`,
  ];
}
