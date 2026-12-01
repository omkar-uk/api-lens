/**
 * Shared steps: talk to Salesforce (authenticate, run fixture SOQL).
 */

import { getAuthCredentials, loadAuthOptionsFromEnv } from '../../auth/jwt.js';
import type { Contract } from '../../contract/schema.js';
import type { RuntimeConfig } from '../../config/resolve.js';
import type { SoqlExecution, ValidationError } from '../../report/index.js';
import {
  assertResolvedOrgIsSandbox,
  getUserInfo,
  SalesforceSessionExpiredError,
  type SessionPlan,
} from '../../sfcli/session.js';
import { fetchFixtures, NoTestDataError } from '../../salesforce/client.js';
import { sanitizeSoqlQuery } from '../../report/sanitize.js';
import { messageOf } from '../errors.js';
import type { Step } from '../runner.js';
import { SkipPipelineError } from '../runner.js';

const MISSING_ENV_PREFIX = 'Missing required environment variable:';

export const authenticate: Step<
  'authentication',
  never,
  { config: RuntimeConfig; sessionPlan: SessionPlan },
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
  run: async (input: { config: RuntimeConfig; sessionPlan: SessionPlan }, tools) => {
    const config = input.config;
    const sessionPlan = input.sessionPlan;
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
            tools.note(`Retrying Salesforce authentication (attempt ${attempt})`);
        }
      );
      accessToken = credentials.accessToken;
      instanceUrl = credentials.instanceUrl;
    }
    let identity:
      { username: string; orgId: string; userId: string; isSandbox?: boolean } | undefined;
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
      sessionPlan,
      authWarnings,
      ...(metricsAttributionBestEffort ? { metricsAttributionBestEffort: true } : {}),
      ...(identity ? { identity } : {}),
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
  run: async ({ contract, accessToken, instanceUrl, apiVersion, config }, tools) => {
    const version = apiVersion ?? '61.0';
    const fixtureQueries: SoqlExecution[] = [];
    try {
      const fixtures = await fetchFixtures(
        contract.fixtures,
        {
          accessToken,
          instanceUrl,
          apiVersion: version,
          timeoutMs: config.org.timeoutMs,
          retries: config.run.retries,
        },
        (attempt) => {
          if (config.output.verbose) tools.note(`Retrying fixture request (attempt ${attempt})`);
        },
        (execution) => {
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
        }
      );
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
