/**
 * contracts/session.ts
 *
 * Salesforce API session handling shared by the pipeline steps.
 *
 * `establishSession` performs one full login (JWT or Salesforce CLI, identity
 * check, sandbox guard). `createSessionHolder` wraps it for a whole run: the
 * session is resolved lazily once, concurrent callers share that single login,
 * and `refresh()` is single-flight. Metrics bridge sessions are NOT part of
 * this holder; they stay per contract.
 */

import { getAuthCredentials, loadAuthOptionsFromEnv } from '../auth/jwt.js';
import type { RuntimeConfig } from '../config/resolve.js';
import type { ValidationError } from '../report/index.js';
import {
  assertResolvedOrgIsSandbox,
  getUserInfo,
  SalesforceSessionExpiredError,
  type SessionPlan,
} from '../sfcli/session.js';

export interface SessionIdentity {
  username: string;
  orgId: string;
  userId: string;
  isSandbox?: boolean;
}

/** Everything the `authenticate` step adds to the pipeline context. */
export interface ApiSession {
  accessToken: string;
  instanceUrl: string;
  apiVersion: string;
  sessionPlan: SessionPlan;
  identity?: SessionIdentity;
  metricsAttributionBestEffort?: boolean;
  authWarnings: ValidationError[];
}

export interface SessionHolder {
  /** The plan the holder logs in with (also used for per-contract metrics sessions). */
  readonly sessionPlan: SessionPlan;
  /** Resolves the session once; concurrent callers share the same login. */
  get(onNote?: (message: string) => void): Promise<ApiSession>;
  /** The most recently resolved session, if any. */
  current(): ApiSession | undefined;
  /**
   * Replaces a rejected session. Pass the access token that was rejected: if
   * another caller already refreshed, that newer session is returned without a
   * second login. Concurrent callers share one refresh.
   */
  refresh(rejectedAccessToken?: string): Promise<ApiSession>;
}

export function createSessionHolder(input: {
  config: RuntimeConfig;
  sessionPlan: SessionPlan;
}): SessionHolder {
  const { config, sessionPlan } = input;
  let session: ApiSession | undefined;
  let pending: Promise<ApiSession> | undefined;

  const run = (before?: () => Promise<void>, onNote?: (message: string) => void) => {
    const attempt = (async (): Promise<ApiSession> => {
      if (before) await before();
      const next = await establishSession(config, sessionPlan, onNote);
      session = next;
      return next;
    })();
    pending = attempt;
    // A failed login must not poison later callers; they retry.
    attempt.then(
      () => {
        if (pending === attempt) pending = undefined;
      },
      () => {
        if (pending === attempt) pending = undefined;
      }
    );
    return attempt;
  };

  return {
    sessionPlan,
    get(onNote) {
      if (session) return Promise.resolve(session);
      return pending ?? run(undefined, onNote);
    },
    current: () => session,
    refresh(rejectedAccessToken) {
      if (pending) return pending;
      if (
        session &&
        rejectedAccessToken !== undefined &&
        session.accessToken !== rejectedAccessToken
      )
        return Promise.resolve(session);
      return run(async () => {
        // Salesforce CLI logins re-read the (refreshed) token from the CLI first.
        if (sessionPlan.auth === 'sf-cli' && sessionPlan.refresh) {
          const refreshed = await sessionPlan.refresh();
          if (!refreshed.accessToken)
            throw new Error('Salesforce CLI did not return a refreshed access token.');
          sessionPlan.org = refreshed;
        }
      });
    },
  };
}

/** True when an error means Salesforce rejected the session (HTTP 401). */
export function isSessionExpired(error: unknown): boolean {
  return (
    error instanceof SalesforceSessionExpiredError ||
    (error instanceof Error && (error as { status?: unknown }).status === 401)
  );
}

/** Performs one complete login for the plan and returns the session. */
export async function establishSession(
  config: RuntimeConfig,
  sessionPlan: SessionPlan,
  onNote?: (message: string) => void
): Promise<ApiSession> {
  let accessToken: string;
  let instanceUrl: string;
  let cliIsSandbox: boolean | undefined;
  if (sessionPlan.auth === 'sf-cli') {
    if (!sessionPlan.org.accessToken)
      throw new Error('Salesforce CLI did not provide an access token for the selected org.');
    ({ accessToken, instanceUrl } = sessionPlan.org);
    cliIsSandbox = sessionPlan.org.isSandbox;
  } else {
    const credentials = await getAuthCredentials(
      loadAuthOptionsFromEnv(config.org.loginUrl),
      config.org.timeoutMs,
      config.run.retries,
      (attempt) => {
        if (config.output.verbose)
          onNote?.(`Retrying Salesforce authentication (attempt ${attempt})`);
      }
    );
    accessToken = credentials.accessToken;
    instanceUrl = credentials.instanceUrl;
  }
  let identity: SessionIdentity | undefined;
  const authWarnings: ValidationError[] = [];
  let metricsAttributionBestEffort = false;
  if (
    (config.metrics.enabled || config.metrics.soqlDetails) &&
    sessionPlan.auth === 'jwt' &&
    sessionPlan.sfSession === 'target-org'
  ) {
    const actual = await getUserInfo(instanceUrl, accessToken, config.org.timeoutMs);
    const sfOrg = sessionPlan.sfOrg;
    if (!sfOrg)
      throw new Error('Could not read the configured Salesforce CLI target org identity.');
    const matches =
      actual.orgId.toLowerCase() === sfOrg.orgId.toLowerCase() &&
      actual.username.toLowerCase() === sfOrg.username.toLowerCase();
    if (!matches && !sessionPlan.allowUserMismatch)
      throw new Error(
        `Salesforce session mismatch: api-lens authenticated as ${actual.username} in org ${actual.orgId}, while sf CLI target-org is ${sfOrg.username} in org ${sfOrg.orgId}. Set metrics.sfCli.allowUserMismatch: true to continue.`
      );
    if (!matches) {
      metricsAttributionBestEffort = true;
      authWarnings.push({
        category: 'metrics',
        field: 'metrics.attribution',
        message: `Metrics may not belong to the tested user: api-lens is ${actual.username}, sf CLI target-org is ${sfOrg.username}.`,
      });
    }
    identity = {
      ...actual,
      ...(sfOrg.isSandbox !== undefined ? { isSandbox: sfOrg.isSandbox } : {}),
    };
  } else if (
    config.metrics.enabled ||
    config.metrics.soqlDetails ||
    sessionPlan.auth === 'sf-cli'
  ) {
    let actual: Awaited<ReturnType<typeof getUserInfo>>;
    try {
      actual = await getUserInfo(instanceUrl, accessToken, config.org.timeoutMs);
    } catch (error) {
      if (
        sessionPlan.auth !== 'sf-cli' ||
        !(error instanceof SalesforceSessionExpiredError) ||
        !sessionPlan.refresh
      )
        throw error;
      const refreshed = await sessionPlan.refresh();
      if (!refreshed.accessToken)
        throw new Error('Salesforce CLI did not return a refreshed access token.', {
          cause: error,
        });
      sessionPlan.org = refreshed;
      accessToken = refreshed.accessToken;
      instanceUrl = refreshed.instanceUrl;
      cliIsSandbox = refreshed.isSandbox;
      actual = await getUserInfo(instanceUrl, accessToken, config.org.timeoutMs);
    }
    identity = { ...actual, ...(cliIsSandbox !== undefined ? { isSandbox: cliIsSandbox } : {}) };
    if (sessionPlan.auth === 'sf-cli') {
      const matches =
        actual.orgId.toLowerCase() === sessionPlan.org.orgId.toLowerCase() &&
        actual.username.toLowerCase() === sessionPlan.org.username.toLowerCase();
      if (!matches)
        throw new Error(
          'Salesforce CLI org details did not match the resolved Salesforce session.'
        );
    }
  }
  const isSandbox = await assertResolvedOrgIsSandbox(
    instanceUrl,
    accessToken,
    config.org.apiVersion,
    config.org.timeoutMs,
    config.org.allowProduction,
    sessionPlan.auth === 'sf-cli' ? cliIsSandbox : undefined,
    config.metrics.enabled || config.metrics.soqlDetails || sessionPlan.auth === 'sf-cli'
  );
  if (identity && sessionPlan.auth === 'sf-cli' && isSandbox !== undefined)
    identity = { ...identity, isSandbox };
  return {
    accessToken,
    instanceUrl,
    apiVersion: config.org.apiVersion,
    sessionPlan,
    authWarnings,
    ...(metricsAttributionBestEffort ? { metricsAttributionBestEffort: true } : {}),
    ...(identity ? { identity } : {}),
  };
}
