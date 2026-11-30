/**
 * Shared steps: talk to Salesforce (authenticate, run fixture SOQL).
 */

import { getAuthCredentials, loadAuthOptionsFromEnv } from '../../auth/jwt.js';
import type { Contract } from '../../contract/schema.js';
import { fetchFixtures, NoTestDataError } from '../../salesforce/client.js';
import { messageOf } from '../errors.js';
import type { Step } from '../runner.js';
import { SkipPipelineError } from '../runner.js';

const MISSING_ENV_PREFIX = 'Missing required environment variable:';

export const authenticate: Step<
  'authentication',
  never,
  object,
  { accessToken: string; instanceUrl: string }
> = {
  phase: 'authentication',
  detail: () => [
    'Establishing Salesforce JWT Bearer session',
    'Waiting for Salesforce OAuth response',
  ],
  run: async (
    input: {
      config?: {
        org?: {
          loginUrl?: string;
          allowProduction?: boolean;
          apiVersion?: string;
          timeoutMs?: number;
        };
        run?: { retries?: number };
        output?: { verbose?: boolean };
      };
    },
    tools
  ) => {
    const loginUrl = input.config?.org?.loginUrl ?? 'https://test.salesforce.com';
    const allowProduction = input.config?.org?.allowProduction === true;
    if (!allowProduction && new URL(loginUrl).hostname === 'login.salesforce.com')
      throw new Error(
        'Production orgs are disabled. Set org.allowProduction: true for production or Developer Edition orgs.'
      );
    const { accessToken, instanceUrl } = await getAuthCredentials(
      loadAuthOptionsFromEnv(loginUrl),
      input.config?.org?.timeoutMs,
      input.config?.run?.retries,
      (attempt) => {
        if (input.config?.output?.verbose)
          tools.note(`Retrying Salesforce authentication (attempt ${attempt})`);
      }
    );
    if (!allowProduction) {
      try {
        const response = await fetch(
          `${instanceUrl}/services/data/v${input.config?.org?.apiVersion ?? '61.0'}/query?q=${encodeURIComponent('SELECT IsSandbox FROM Organization LIMIT 1')}`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(input.config?.org?.timeoutMs ?? 30_000),
          }
        );
        if (!response.ok) throw new Error('Organization query failed');
        const payload = (await response.json()) as { records?: { IsSandbox?: boolean }[] };
        if (payload.records?.[0]?.IsSandbox !== true)
          throw new Error('The Salesforce org is not a sandbox.');
      } catch {
        throw new Error(
          'Could not confirm that the org is a sandbox. Set org.allowProduction: true for production or Developer Edition orgs.'
        );
      }
    }
    return { accessToken, instanceUrl };
  },
  success: () => ['Access token acquired'],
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
    config: {
      org: { timeoutMs: number };
      run: { retries: number };
      output: { verbose: boolean };
      fixtures: { onEmpty: 'error' | 'skip' };
    };
  },
  { fixtures: Record<string, string> }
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
    try {
      return {
        fixtures: await fetchFixtures(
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
          }
        ),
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
