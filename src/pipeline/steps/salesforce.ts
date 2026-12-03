/**
 * Shared steps: talk to Salesforce (authenticate, run fixture SOQL).
 */

import type { Contract } from '../../contract/schema.js';
import type { RuntimeConfig } from '../../config/resolve.js';
import type { SoqlExecution, ValidationError } from '../../report/index.js';
import type { SessionPlan } from '../../sfcli/session.js';
import { establishSession, isSessionExpired, type SessionHolder } from '../../contract/session.js';
import {
  fetchFixtures,
  NoTestDataError,
  type FixtureQueryExecution,
  type SalesforceClientConfig,
} from '../../salesforce/client.js';
import { sanitizeSoqlQuery } from '../../report/sanitize.js';
import { messageOf } from '../errors.js';
import type { Step } from '../runner.js';
import { SkipPipelineError } from '../runner.js';

const MISSING_ENV_PREFIX = 'Missing required environment variable:';

export const authenticate: Step<
  'authentication',
  never,
  { config: RuntimeConfig; sessionPlan: SessionPlan; sessionHolder?: SessionHolder },
  {
    accessToken: string;
    instanceUrl: string;
    sessionPlan: SessionPlan;
    identity?: { username: string; orgId: string; userId: string; isSandbox?: boolean };
    metricsAttributionBestEffort?: boolean;
    authWarnings: ValidationError[];
  }
> = {
  phase: 'authentication',
  detail: ({ sessionPlan }) =>
    sessionPlan.auth === 'sf-cli'
      ? ['Using the configured Salesforce CLI session', 'Verifying Salesforce user identity']
      : ['Establishing Salesforce JWT Bearer session', 'Waiting for Salesforce OAuth response'],
  run: async (input, tools) => {
    const note = (message: string): void => tools.note(message);
    // With a run-scoped holder the login happens once and is shared; without
    // one (a single validateCommand call) every run logs in on its own.
    const session = input.sessionHolder
      ? await input.sessionHolder.get(note)
      : await establishSession(input.config, input.sessionPlan, note);
    return {
      accessToken: session.accessToken,
      instanceUrl: session.instanceUrl,
      sessionPlan: session.sessionPlan,
      authWarnings: session.authWarnings,
      ...(session.metricsAttributionBestEffort ? { metricsAttributionBestEffort: true } : {}),
      ...(session.identity ? { identity: session.identity } : {}),
    };
  },
  success: ({ sessionPlan }) => [
    sessionPlan.auth === 'sf-cli' ? 'Salesforce CLI session acquired' : 'Access token acquired',
  ],
  failure: (error) => `Authentication failed: ${messageOf(error)}`,
  afterRun: (_output, _input, tools) => {
    tools.note('Authentication successful.');
  },
};

export const fetchSoqlFixtures: Step<
  'fixtures',
  never,
  {
    contract: Pick<Contract, 'fixtures'>;
    accessToken: string;
    instanceUrl: string;
    /** Salesforce REST API version, for example "61.0". */
    apiVersion: string | undefined;
    config: RuntimeConfig;
    fixtureCache?: Map<string, Promise<string>>;
    sessionHolder?: SessionHolder;
  },
  { fixtures: Record<string, string>; fixtureQueries?: SoqlExecution[] }
> = {
  phase: 'fixtures',
  detail: ({ contract }) => {
    const count = Object.keys(contract.fixtures).length;
    return [
      count === 0
        ? 'No SOQL fixtures configured'
        : `Running ${count} SOQL ${count === 1 ? 'query' : 'queries'}`,
    ];
  },
  run: async (
    { contract, accessToken, instanceUrl, apiVersion, config, fixtureCache, sessionHolder },
    tools
  ) => {
    const version = apiVersion ?? '61.0';
    const fixtureQueries: SoqlExecution[] = [];
    const onRetry = (attempt: number): void => {
      if (config.output.verbose) tools.note(`Retrying fixture request (attempt ${attempt})`);
    };
    const onQuery = (execution: FixtureQueryExecution): void => {
      if (!config.output.verbose) return;
      const detail: SoqlExecution = {
        source: 'fixture',
        label: execution.fixture,
        query: sanitizeSoqlQuery(execution.query, config.safety.redact),
        executionTimeMs: execution.elapsedMs,
        timing: 'client-round-trip',
        ...(execution.rows !== undefined ? { rows: execution.rows } : {}),
        ...(execution.query.length > 2000 ? { truncated: true } : {}),
      };
      fixtureQueries.push(detail);
    };

    const fetchAll = async (token: string, url: string): Promise<Record<string, string>> => {
      const clientConfig: SalesforceClientConfig = {
        accessToken: token,
        instanceUrl: url,
        apiVersion: version,
        timeoutMs: config.org.timeoutMs,
        retries: config.run.retries,
      };
      const entries = Object.entries(contract.fixtures);
      return config.fixtures.cache && fixtureCache && entries.length > 0
        ? fetchFixturesWithCache(
            entries,
            fixtureCache,
            url,
            version,
            clientConfig,
            onRetry,
            onQuery
          )
        : fetchFixtures(contract.fixtures, clientConfig, onRetry, onQuery);
    };

    try {
      // Another work item may already have refreshed the shared session.
      const latest = sessionHolder?.current();
      const token = latest?.accessToken ?? accessToken;
      const url = latest?.instanceUrl ?? instanceUrl;
      let fixtures: Record<string, string>;
      try {
        fixtures = await fetchAll(token, url);
      } catch (error) {
        if (!sessionHolder || !isSessionExpired(error)) throw error;
        // One shared refresh, then one retry.
        const fresh = await sessionHolder.refresh(token);
        fixtures = await fetchAll(fresh.accessToken, fresh.instanceUrl);
      }
      return {
        fixtures,
        ...(fixtureQueries.length > 0 ? { fixtureQueries } : {}),
      };
    } catch (error) {
      if (error instanceof NoTestDataError && config.fixtures.onEmpty === 'skip')
        throw new SkipPipelineError(error.message);
      throw error;
    }
  },
  success: ({ fixtures }) => [`Resolved ${Object.keys(fixtures).length} fixture(s)`],
  failure: (error) => {
    if (error instanceof NoTestDataError) return `No test data: ${error.message}`;
    if (error instanceof Error && error.message.startsWith(MISSING_ENV_PREFIX)) {
      return error.message;
    }
    return `Error fetching test fixtures: ${messageOf(error)}`;
  },
  afterRun: ({ fixtures }, _input, tools) => {
    tools.note(`Loaded ${Object.keys(fixtures).length} fixture(s).`);
  },
};

function fixtureCacheKey(
  instanceUrl: string,
  apiVersion: string,
  soql: string,
  field: string
): string {
  return JSON.stringify([instanceUrl, apiVersion, soql, field]);
}

async function fetchFixturesWithCache(
  entries: [string, Contract['fixtures'][string]][],
  cache: Map<string, Promise<string>>,
  instanceUrl: string,
  apiVersion: string,
  clientConfig: SalesforceClientConfig,
  onRetry: (attempt: number) => void,
  onQuery: (execution: FixtureQueryExecution) => void
): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  for (const [varName, fixture] of entries) {
    const key = fixtureCacheKey(instanceUrl, apiVersion, fixture.soql, fixture.field);
    let pending = cache.get(key);
    if (!pending) {
      let request: Promise<string>;
      try {
        request = fetchFixtures({ [varName]: fixture }, clientConfig, onRetry, onQuery).then(
          (resolved) => {
            const value = resolved[varName];
            if (value === undefined) {
              throw new Error(`Missing fixture value for '${varName}'.`);
            }
            return value;
          }
        );
      } catch (error: unknown) {
        request = Promise.reject(error);
      }
      pending = request.catch((error: unknown) => {
        if (cache.get(key) === pending) {
          cache.delete(key);
        }
        throw error;
      });
      cache.set(key, pending);
    }
    results[varName] = await pending;
  }
  return results;
}
