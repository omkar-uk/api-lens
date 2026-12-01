import { randomUUID } from 'node:crypto';
import type { RuntimeConfig } from '../config/resolve.js';
import type { EndpointMetricLimit, EndpointMetrics, SoqlExecution } from '../report/index.js';
import { redactSecrets, sanitizeSoqlQuery } from '../report/sanitize.js';
import { createBridgeSfSession, getSalesforceServerTime } from './session.js';
import type { BridgeSfSession, SessionPlan } from './session.js';
import { SfCliError, type SfJsonResult, type SfRunner } from './runner.js';

const MAX_DEBUG_LOG_CHARS = 2_000_000;
const locks = new Map<string, Promise<void>>();

export interface MetricsRequestInfo {
  endpoint: string;
  method: string;
  responseTimeMs: number;
  elapsedSincePrepareMs: number;
}

export interface MetricsContext {
  status: 'ready' | 'unavailable';
  reason?: string;
  targetOrg?: string;
  env?: Record<string, string>;
  bridge?: BridgeSfSession;
  userId?: string;
  serverMarkerMs?: number;
  preparedAtMonotonic?: number;
  traceFlagId?: string;
  traceFlagCreated?: boolean;
  debugLevelId?: string;
  debugLevelCreated?: boolean;
  selectedLogId?: string;
  releaseLock?: () => void;
  attributionBestEffort?: boolean;
  fixtureQueries?: SoqlExecution[];
}

export interface MetricsPrepareInput {
  config: RuntimeConfig;
  sessionPlan: SessionPlan;
  accessToken: string;
  instanceUrl: string;
  userId: string;
  attributionBestEffort?: boolean;
  fixtureQueries?: SoqlExecution[];
}

export interface MetricsCollector {
  prepare(ctx: MetricsPrepareInput): Promise<MetricsContext>;
  collect(ctx: MetricsContext, requestInfo: MetricsRequestInfo): Promise<MetricsCollectionResult>;
  cleanup(ctx: MetricsContext): Promise<void>;
}

export interface MetricsCollectionResult extends EndpointMetrics {
  soqlExecutions?: SoqlExecution[];
}

interface ApexLogRecord {
  [key: string]: unknown;
  Id: string;
  StartTime?: string;
  Operation?: string;
  Request?: string;
  DurationMilliseconds?: number | string;
  LogLength?: number | string;
  Status?: string;
}

export class SfMetricsCollector implements MetricsCollector {
  constructor(
    private readonly sf: SfRunner,
    private readonly config: RuntimeConfig
  ) {}

  async prepare(input: MetricsPrepareInput): Promise<MetricsContext> {
    if (!input.config.metrics.enabled && !input.config.metrics.soqlDetails)
      return { status: 'unavailable', reason: 'Metrics are disabled.' };
    const context: MetricsContext = { status: 'ready' };
    try {
      const target = await this.getTarget(input, context);
      context.targetOrg = target.name;
      if (target.env) context.env = target.env;
      if (target.bridge) context.bridge = target.bridge;
      context.userId = input.userId;
      if (input.attributionBestEffort) context.attributionBestEffort = true;
      if (this.config.metrics.soqlDetails && this.config.output.verbose && input.fixtureQueries)
        context.fixtureQueries = input.fixtureQueries;
      context.releaseLock = await acquireUserLock(input.userId);

      const serverNow = await getSalesforceServerTime(
        input.instanceUrl,
        input.accessToken,
        input.config.org.timeoutMs
      );
      const debugLevel = await this.ensureDebugLevel(
        target.name,
        target.env,
        context,
        input.config.metrics.soqlDetails && input.config.output.verbose
      );
      await this.ensureTraceFlag(
        target.name,
        target.env,
        input.userId,
        debugLevel,
        serverNow,
        context
      );
      context.serverMarkerMs = await getSalesforceServerTime(
        input.instanceUrl,
        input.accessToken,
        input.config.org.timeoutMs
      );
      context.preparedAtMonotonic = performance.now();
      return context;
    } catch (error) {
      context.status = 'unavailable';
      context.reason = safeReason(error);
      return context;
    }
  }

  async collect(
    context: MetricsContext,
    requestInfo: MetricsRequestInfo
  ): Promise<MetricsCollectionResult> {
    if (context.status !== 'ready' || !context.targetOrg || context.serverMarkerMs === undefined)
      return this.unavailable(context, context.reason ?? 'Metrics preparation did not complete.');

    try {
      const records = await this.waitForMatchingLogs(context, requestInfo);
      if (records.length === 0)
        return this.unavailable(
          context,
          `No matching Apex debug log appeared within ${this.config.metrics.waitMs} ms.`
        );
      const attributed = chooseLog(records, context.serverMarkerMs, requestInfo);
      if (attributed.attribution === 'ambiguous')
        return this.unavailable(
          context,
          'Several Apex logs matched the endpoint equally well; attribution is ambiguous.',
          'ambiguous'
        );
      const log = attributed.record;
      if (!log) return this.unavailable(context, 'No matching Apex debug log was found.');
      const logLength = numberValue(log.LogLength);
      if (logLength !== undefined && logLength > MAX_DEBUG_LOG_CHARS)
        return this.unavailable(
          context,
          'The matching Apex debug log exceeded the 2 MB parse limit.'
        );

      context.selectedLogId = log.Id;
      const body = await this.getLogBody(context.targetOrg, context.env, log.Id);
      if (body.length > MAX_DEBUG_LOG_CHARS)
        return this.unavailable(
          context,
          'The matching Apex debug log exceeded the 2 MB parse limit.'
        );
      const soqlExecutions =
        this.config.metrics.soqlDetails && this.config.output.verbose
          ? [
              ...(context.fixtureQueries ?? []),
              ...parseSoqlExecutions(body).map((execution) => ({
                ...execution,
                source: 'endpoint' as const,
                query: sanitizeSoqlQuery(execution.query, this.config.safety.redact),
                ...(execution.query.length > 2000 ? { truncated: true } : {}),
              })),
            ]
          : undefined;
      const limits = this.config.metrics.enabled ? parseLimitUsage(body) : undefined;
      if (this.config.metrics.enabled && !limits)
        return this.unavailable(
          context,
          'The Apex debug log did not contain a readable LIMIT_USAGE_FOR_NS section.',
          undefined,
          soqlExecutions
        );
      const serverDurationMs = numberValue(log.DurationMilliseconds);
      return {
        status: 'collected',
        attribution:
          this.config.run.concurrency > 1 || context.attributionBestEffort
            ? 'best-effort'
            : attributed.attribution,
        ...(this.config.metrics.enabled && serverDurationMs !== undefined
          ? { serverDurationMs }
          : {}),
        ...(limits ? { limits } : {}),
        ...(soqlExecutions?.length ? { soqlExecutions } : {}),
        logId: log.Id,
      };
    } catch (error) {
      return this.unavailable(context, safeReason(error));
    }
  }

  async cleanup(context: MetricsContext): Promise<void> {
    try {
      if (context.targetOrg && context.traceFlagId) {
        if (context.traceFlagCreated) {
          await this.ignoreCleanupError(() =>
            this.run(
              [
                'data',
                'delete',
                'record',
                '--use-tooling-api',
                '--sobject',
                'TraceFlag',
                '--record-id',
                context.traceFlagId!,
                '--target-org',
                context.targetOrg!,
                '--json',
              ],
              context.env
            )
          );
        }
      }
      if (context.targetOrg && context.selectedLogId && this.config.metrics.deleteLogs)
        await this.ignoreCleanupError(() =>
          this.run(
            [
              'data',
              'delete',
              'record',
              '--use-tooling-api',
              '--sobject',
              'ApexLog',
              '--record-id',
              context.selectedLogId!,
              '--target-org',
              context.targetOrg!,
              '--json',
            ],
            context.env
          )
        );
      if (context.targetOrg && context.debugLevelId && context.debugLevelCreated)
        await this.ignoreCleanupError(() =>
          this.run(
            [
              'data',
              'delete',
              'record',
              '--use-tooling-api',
              '--sobject',
              'DebugLevel',
              '--record-id',
              context.debugLevelId!,
              '--target-org',
              context.targetOrg!,
              '--json',
            ],
            context.env
          )
        );
    } finally {
      try {
        await context.bridge?.cleanup();
      } finally {
        context.releaseLock?.();
      }
    }
  }

  private async getTarget(
    input: MetricsPrepareInput,
    context: MetricsContext
  ): Promise<{ name: string; env?: Record<string, string>; bridge?: BridgeSfSession }> {
    const { sessionPlan } = input;
    if (sessionPlan.auth === 'sf-cli') return { name: sessionPlan.targetOrg };
    if (sessionPlan.sfSession === 'target-org') {
      if (!sessionPlan.targetOrg)
        throw new SfCliError('metrics.sfCli.targetOrg is required for metrics collection.');
      return { name: sessionPlan.targetOrg };
    }
    const bridge = await createBridgeSfSession(
      this.sf,
      input.accessToken,
      input.instanceUrl,
      input.config.org.timeoutMs
    );
    context.bridge = bridge;
    return { name: bridge.targetOrg, env: bridge.env, bridge };
  }

  private async ensureDebugLevel(
    targetOrg: string,
    env: Record<string, string> | undefined,
    context: MetricsContext,
    verbose: boolean
  ): Promise<string> {
    const found = await this.query(
      targetOrg,
      env,
      "SELECT Id, ApexCode, ApexProfiling, Callout, Database, System, Validation, Visualforce, Workflow FROM DebugLevel WHERE DeveloperName LIKE 'ApiLensMetrics%' ORDER BY CreatedDate DESC LIMIT 50"
    );
    const matching = found.find((row) => debugLevelIsSuitable(row, verbose));
    if (matching && typeof matching['Id'] === 'string') {
      context.debugLevelId = matching['Id'];
      return matching['Id'];
    }
    const developerName = `ApiLensMetrics_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    const created = await this.run(
      [
        'data',
        'create',
        'record',
        '--use-tooling-api',
        '--sobject',
        'DebugLevel',
        '--values',
        `DeveloperName=${developerName} MasterLabel=${developerName} ApexCode=NONE ApexProfiling=FINEST Callout=NONE Database=${verbose ? 'INFO' : 'NONE'} System=NONE Validation=NONE Visualforce=NONE Workflow=NONE`,
        '--target-org',
        targetOrg,
        '--json',
      ],
      env
    );
    const id = recordId(created.result);
    if (!id) throw new SfCliError('Salesforce CLI did not return the created DebugLevel ID.');
    context.debugLevelId = id;
    context.debugLevelCreated = true;
    return id;
  }

  private async ensureTraceFlag(
    targetOrg: string,
    env: Record<string, string> | undefined,
    userId: string,
    debugLevelId: string,
    serverNow: number,
    context: MetricsContext
  ): Promise<void> {
    const rows = await this.query(
      targetOrg,
      env,
      `SELECT Id, DebugLevelId, StartDate, ExpirationDate, LogType FROM TraceFlag WHERE TracedEntityId = '${escapeSoql(userId)}' ORDER BY ExpirationDate DESC LIMIT 50`
    );
    const existing = rows.find((row) => {
      const start = Date.parse(stringValue(row['StartDate']) ?? '');
      const expiration = Date.parse(stringValue(row['ExpirationDate']) ?? '');
      return (
        Number.isFinite(start) &&
        Number.isFinite(expiration) &&
        start <= serverNow &&
        expiration > serverNow + this.config.metrics.waitMs + 60_000 &&
        row['DebugLevelId'] === debugLevelId &&
        row['LogType'] === 'DEVELOPER_LOG'
      );
    });
    if (existing && typeof existing['Id'] === 'string') {
      context.traceFlagId = existing['Id'];
      return;
    }

    const startDate = new Date(serverNow - 60_000).toISOString();
    const expirationDate = new Date(serverNow + 4 * 60_000).toISOString();
    const created = await this.run(
      [
        'data',
        'create',
        'record',
        '--use-tooling-api',
        '--sobject',
        'TraceFlag',
        '--values',
        `DebugLevelId=${debugLevelId} StartDate=${startDate} ExpirationDate=${expirationDate} LogType=DEVELOPER_LOG TracedEntityId=${userId}`,
        '--target-org',
        targetOrg,
        '--json',
      ],
      env
    );
    const id = recordId(created.result);
    if (!id) throw new SfCliError('Salesforce CLI did not return the created TraceFlag ID.');
    context.traceFlagId = id;
    context.traceFlagCreated = true;
  }

  private async waitForMatchingLogs(
    context: MetricsContext,
    requestInfo: MetricsRequestInfo
  ): Promise<ApexLogRecord[]> {
    const startedAt = Date.now();
    let delayMs = 100;
    while (true) {
      const since = new Date(context.serverMarkerMs!).toISOString();
      const query = `SELECT Id, StartTime, LogUserId, Operation, Request, DurationMilliseconds, LogLength, Status FROM ApexLog WHERE StartTime >= ${since} AND LogUserId = '${escapeSoql(context.userId!)}' ORDER BY StartTime DESC LIMIT 50`;
      const rows = await this.query(context.targetOrg!, context.env, query);
      const matching: ApexLogRecord[] = [];
      for (const row of rows) {
        if (!isApexLogRecord(row)) continue;
        if (!logMatchesRequest(row, requestInfo.endpoint)) continue;
        if (/pending|processing/i.test(stringValue(row['Status']) ?? '')) continue;
        matching.push(row);
      }
      if (matching.length > 0) return matching;
      const elapsed = Date.now() - startedAt;
      if (elapsed >= this.config.metrics.waitMs) return [];
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(delayMs, this.config.metrics.waitMs - elapsed))
      );
      delayMs = Math.min(delayMs * 2, 1500);
    }
  }

  private async getLogBody(
    targetOrg: string,
    env: Record<string, string> | undefined,
    logId: string
  ): Promise<string> {
    const result = await this.run(
      ['apex', 'get', 'log', '--target-org', targetOrg, '--log-id', logId, '--json'],
      env
    );
    const body = logBody(result.result);
    if (body === undefined) throw new SfCliError('Salesforce CLI returned no Apex log text.');
    return body;
  }

  private async query(
    targetOrg: string,
    env: Record<string, string> | undefined,
    soql: string
  ): Promise<Record<string, unknown>[]> {
    const result = await this.run(
      ['data', 'query', '--use-tooling-api', '--query', soql, '--target-org', targetOrg, '--json'],
      env
    );
    return records(result.result);
  }

  private run(args: string[], env?: Record<string, string>): Promise<SfJsonResult> {
    return this.sf.run(args, { ...(env ? { env } : {}), timeoutMs: this.config.org.timeoutMs });
  }

  private async ignoreCleanupError(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch {
      // Cleanup is best-effort; it must not replace the request or metrics result.
    }
  }

  private unavailable(
    context: MetricsContext,
    reason: string,
    attribution?: EndpointMetrics['attribution'],
    soqlExecutions?: SoqlExecution[]
  ): MetricsCollectionResult {
    const details =
      soqlExecutions ??
      (this.config.metrics.soqlDetails && this.config.output.verbose
        ? context.fixtureQueries
        : undefined);
    return {
      status: 'unavailable',
      reason,
      ...(attribution ? { attribution } : {}),
      ...(details?.length ? { soqlExecutions: details } : {}),
    };
  }
}

export function parseLimitUsage(body: string): EndpointMetrics['limits'] | undefined {
  if (body.length > MAX_DEBUG_LOG_CHARS) return undefined;
  const totals = new Map<string, { used: number; limit: number }>();
  let inSection = false;
  for (const line of body.split(/\r?\n/)) {
    const entry = stripLogTimestamp(line).trim();
    if (entry.startsWith('LIMIT_USAGE_FOR_NS|')) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    if (entry.length > 4096) {
      inSection = false;
      continue;
    }
    if (entry.startsWith('CUMULATIVE_LIMIT_USAGE_END')) {
      inSection = false;
      continue;
    }
    // Other Apex log events, such as USER_DEBUG, end the limit section. This
    // keeps debug text that resembles a metric line from being treated as data.
    if (/^[A-Z_][A-Z_0-9]*\|/.test(entry)) {
      inSection = false;
      continue;
    }
    const match =
      /^(Number of SOQL queries|Number of query rows|Number of DML statements|Number of DML rows|Maximum CPU time|CPU time|Maximum heap size|Number of callouts):\s*([\d,]+)\s+out of\s+([\d,]+)/i.exec(
        entry
      );
    if (!match) continue;
    const used = Number(match[2]?.replaceAll(',', ''));
    const limit = Number(match[3]?.replaceAll(',', ''));
    if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) continue;
    const key = metricKey(match[1] ?? '');
    if (!key) continue;
    const existing = totals.get(key);
    totals.set(key, {
      // Usage can be reported per namespace. Sum counts and keep the greatest
      // observed budget so repeated namespace limits do not inflate it.
      used: (existing?.used ?? 0) + used,
      limit: Math.max(existing?.limit ?? 0, limit),
    });
  }
  if (totals.size === 0) return undefined;
  const output: NonNullable<EndpointMetrics['limits']> = {};
  for (const key of [
    'cpuTimeMs',
    'soqlQueries',
    'queryRows',
    'dmlStatements',
    'dmlRows',
    'heapBytes',
    'callouts',
  ] as const) {
    const measure = totals.get(key);
    if (!measure) continue;
    const entry: EndpointMetricLimit = {
      used: measure.used,
      limit: measure.limit,
      percent: Number(((measure.used / measure.limit) * 100).toFixed(2)),
    };
    output[key] = entry;
  }
  return output;
}

export function parseSoqlExecutions(body: string): SoqlExecution[] {
  if (body.length > MAX_DEBUG_LOG_CHARS) return [];
  const executions: Array<{
    query: string;
    line?: string;
    startedAtNs?: number;
    executionTimeMs?: number;
    rows?: number;
    truncated?: boolean;
    ended?: boolean;
  }> = [];

  for (const line of body.split(/\r?\n/)) {
    const event = parseSoqlEvent(line);
    if (!event) continue;
    if (event.name === 'SOQL_EXECUTE_BEGIN') {
      const segments = event.payload.split('|');
      const lineReference = /^\[(.+)\]$/.exec(segments[0] ?? '')?.[1];
      if (/^Aggregations:/i.test(segments[1] ?? '')) segments.splice(1, 1);
      const query = segments.slice(1).join('|').trim();
      if (!query) continue;
      executions.push({
        query: query.slice(0, 4000),
        ...(lineReference ? { line: lineReference } : {}),
        ...(event.elapsedNs !== undefined ? { startedAtNs: event.elapsedNs } : {}),
        ...(query.length > 4000 ? { truncated: true } : {}),
      });
      continue;
    }

    const segments = event.payload.split('|');
    const lineReference = /^\[(.+)\]$/.exec(segments[0] ?? '')?.[1];
    let index = -1;
    for (let position = executions.length - 1; position >= 0; position -= 1) {
      const candidate = executions[position];
      if (candidate && !candidate.ended) {
        if (!lineReference || candidate.line === lineReference) {
          index = position;
          break;
        }
      }
    }
    if (index < 0) continue;
    const execution = executions[index];
    if (!execution) continue;
    execution.ended = true;
    const durationMatch = /(?:^|\|)Duration:\s*([\d.]+)(?:\s*ms)?(?:\||$)/i.exec(event.payload);
    const rowsMatch = /(?:^|\|)Rows:\s*(\d+)(?:\||$)/i.exec(event.payload);
    const explicitDuration = numberValue(durationMatch?.[1]);
    const timestampDuration =
      event.elapsedNs !== undefined && execution.startedAtNs !== undefined
        ? (event.elapsedNs - execution.startedAtNs) / 1_000_000
        : undefined;
    if (explicitDuration !== undefined) execution.executionTimeMs = explicitDuration;
    else if (timestampDuration !== undefined && timestampDuration >= 0)
      execution.executionTimeMs = Number(timestampDuration.toFixed(3));
    const rows = numberValue(rowsMatch?.[1]);
    if (rows !== undefined) execution.rows = rows;
  }

  return executions.map((execution) => ({
    source: 'endpoint',
    query: execution.query,
    timing: 'server',
    ...(execution.executionTimeMs !== undefined
      ? { executionTimeMs: execution.executionTimeMs }
      : {}),
    ...(execution.rows !== undefined ? { rows: execution.rows } : {}),
    ...(execution.truncated ? { truncated: true } : {}),
  }));
}

function parseSoqlEvent(
  line: string
):
  | { name: 'SOQL_EXECUTE_BEGIN' | 'SOQL_EXECUTE_END'; payload: string; elapsedNs?: number }
  | undefined {
  for (const name of ['SOQL_EXECUTE_BEGIN', 'SOQL_EXECUTE_END'] as const) {
    const marker = `|${name}|`;
    const markerAt = line.indexOf(marker);
    const startsWithEvent = line.startsWith(`${name}|`);
    if (markerAt < 0 && !startsWithEvent) continue;
    const prefix = markerAt < 0 ? '' : line.slice(0, markerAt);
    // Salesforce logs commonly use tenths here (for example `.0`), not a
    // fixed three-digit millisecond fraction.
    if (prefix && !/^\d{2}:\d{2}:\d{2}\.\d+\s+\(\d+\)$/.test(prefix)) continue;
    const elapsed = /\((\d+)\)$/.exec(prefix)?.[1];
    const payload =
      markerAt < 0 ? line.slice(name.length + 1) : line.slice(markerAt + marker.length);
    return {
      name,
      payload,
      ...(elapsed !== undefined && Number.isFinite(Number(elapsed))
        ? { elapsedNs: Number(elapsed) }
        : {}),
    };
  }
  return undefined;
}

function metricKey(label: string): string | undefined {
  if (/SOQL queries/i.test(label)) return 'soqlQueries';
  if (/query rows/i.test(label)) return 'queryRows';
  if (/DML statements/i.test(label)) return 'dmlStatements';
  if (/DML rows/i.test(label)) return 'dmlRows';
  if (/CPU time/i.test(label)) return 'cpuTimeMs';
  if (/heap size/i.test(label)) return 'heapBytes';
  if (/callouts/i.test(label)) return 'callouts';
  return undefined;
}

function stripLogTimestamp(line: string): string {
  return line.replace(/^\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+\(\d+\)\|/, '');
}

function debugLevelIsSuitable(row: Record<string, unknown>, verbose: boolean): boolean {
  return (
    row['ApexCode'] === 'NONE' &&
    row['ApexProfiling'] === 'FINEST' &&
    row['Callout'] === 'NONE' &&
    row['Database'] === (verbose ? 'INFO' : 'NONE') &&
    row['System'] === 'NONE' &&
    row['Validation'] === 'NONE' &&
    row['Visualforce'] === 'NONE' &&
    row['Workflow'] === 'NONE'
  );
}

export function chooseLog(
  logs: ApexLogRecord[],
  markerMs: number,
  requestInfo: MetricsRequestInfo
): { record?: ApexLogRecord; attribution: 'exact' | 'best-effort' | 'ambiguous' } {
  const matches = logs.filter((log) => logMatchesRequest(log, requestInfo.endpoint));
  if (matches.length === 0) return { attribution: 'ambiguous' };
  const expectedStart =
    markerMs + Math.max(0, requestInfo.elapsedSincePrepareMs - requestInfo.responseTimeMs);
  const ranked = matches
    .map((record) => ({
      record,
      distance: Math.abs((Date.parse(record.StartTime ?? '') || markerMs) - expectedStart),
      operationMatches: requestMatches(record.Operation, requestInfo.endpoint),
    }))
    .sort(
      (left, right) =>
        Number(right.operationMatches) - Number(left.operationMatches) ||
        left.distance - right.distance
    );
  const first = ranked[0];
  const second = ranked[1];
  if (!first) return { attribution: 'ambiguous' };
  if (
    second &&
    first.operationMatches === second.operationMatches &&
    first.distance === second.distance
  )
    return { attribution: 'ambiguous' };
  return {
    record: first.record,
    attribution: ranked.length === 1 && first.operationMatches ? 'exact' : 'best-effort',
  };
}

function requestMatches(request: unknown, endpoint: string): boolean {
  if (typeof request !== 'string') return false;
  const expected = endpoint.split(/[?#]/, 1)[0] ?? endpoint;
  const expectedPaths = new Set([expected, expected.replace(/^\/services\/apexrest(?=\/|$)/i, '')]);
  const normalized = request.replace(/https?:\/\/[^/\s]+/i, '');
  const requestPaths = normalized
    .split(/\s+/)
    .map((part) => part.split(/[?#]/, 1)[0] ?? part)
    .filter((part) => part.startsWith('/'));
  return requestPaths.some((requestPath) => {
    const candidates = [requestPath, requestPath.replace(/^\/services\/apexrest(?=\/|$)/i, '')];
    return candidates.some((candidate) => expectedPaths.has(candidate));
  });
}

function logMatchesRequest(log: ApexLogRecord, endpoint: string): boolean {
  // Salesforce's ApexLog shape puts the REST route in Operation (for example,
  // `/contacts/003...`) and commonly reports Request as the generic `Api`.
  // Older/alternate CLI/API shapes may instead include the URL in Request.
  return requestMatches(log.Operation, endpoint) || requestMatches(log.Request, endpoint);
}

function isApexLogRecord(value: Record<string, unknown>): value is ApexLogRecord {
  return typeof value['Id'] === 'string';
}

function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return [];
  const rows = value['records'] ?? value['result'];
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function recordId(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of ['id', 'Id']) if (typeof value[key] === 'string') return value[key];
  return undefined;
}

function logBody(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const body = logBody(entry);
      if (body !== undefined) return body;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of ['log', 'logs', 'body', 'logBody']) {
    const body = value[key];
    if (typeof body === 'string') return body;
    if (Array.isArray(body)) {
      const nested = logBody(body);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const result = Number(value);
    if (Number.isFinite(result)) return result;
  }
  return undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function escapeSoql(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
}

function safeReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'Salesforce metrics collection failed.';
  const category = /insufficient[_ ]access|insufficient[_ ]privilege|permission/i.test(raw)
    ? 'Insufficient Salesforce permissions for metrics collection'
    : /not authorized|no authorization|unauthenticated|invalid_session|expired.{0,20}token/i.test(
          raw
        )
      ? 'Salesforce CLI is not authorized for metrics collection'
      : undefined;
  return redactSecrets(raw)
    .replace(/^/u, category ? `${category}: ` : '')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 500);
}

async function acquireUserLock(userId: string): Promise<() => void> {
  const previous = locks.get(userId) ?? Promise.resolve();
  let releaseCurrent: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const queue = previous.then(() => current);
  locks.set(userId, queue);
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseCurrent();
    if (locks.get(userId) === queue) locks.delete(userId);
  };
}
