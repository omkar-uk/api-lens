import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeConfig } from '../config/resolve.js';
import { SFDX_ACCESS_TOKEN_ENV, SfCliError, type SfRunner, sfInstallHint } from './runner.js';

// Module provides Salesforce CLI session management for the api-lens tool.
// Handles authentication, org info parsing, session plan resolution, and bridge session creation.

// CLI 2.136.8 introduced the supported `org auth show-access-token` command;
// later versions permanently redact credentials from `org display` output.
export const MINIMUM_SF_VERSION = '2.136.8';

// Organization information returned by Salesforce CLI or OAuth.
// Contains credentials, org identity, and sandbox status.
export interface SfOrgInfo {
  accessToken?: string;
  instanceUrl: string;
  username: string;
  orgId: string;
  userId?: string;
  isSandbox?: boolean;
}

// Error thrown when the active Salesforce session expires (HTTP 401).
export class SalesforceSessionExpiredError extends Error {
  constructor() {
    super('Salesforce rejected the active session with HTTP 401.');
    this.name = 'SalesforceSessionExpiredError';
  }
}

// Preflight check result containing CLI version and optional org info.
export interface SfPreflight {
  version: string;
  org?: SfOrgInfo;
}

// Session plan defines the authentication flow and org configuration.
// jwt: JWT-based authentication; sf-cli: Salesforce CLI-based authentication.
export type SessionPlan =
  | {
      auth: 'jwt';
      sfSession: 'bridge' | 'target-org';
      targetOrg: string | null;
      allowUserMismatch: boolean;
      sfOrg?: SfOrgInfo;
    }
  | {
      auth: 'sf-cli';
      sfSession: 'bridge' | 'target-org';
      targetOrg: string;
      allowUserMismatch: boolean;
      org: SfOrgInfo;
      refresh?: () => Promise<SfOrgInfo>;
    };

// Bridge session running a Salesforce CLI process in a temp directory.
// Provides target org, environment variables (including access token), and cleanup.
export interface BridgeSfSession {
  targetOrg: string;
  env: Record<string, string>;
  cleanup(): Promise<void>;
}

// Validates that the Salesforce CLI is usable and meets the minimum version requirement.
// Checks CLI version, ensures target org is configured, and runs `org display` to verify auth.
// Returns preflight data with version and org info, or undefined if not using sf-cli auth.
export async function assertSfCliUsable(
  config: RuntimeConfig,
  sf: SfRunner
): Promise<SfPreflight | undefined> {
  if (!config.metrics.enabled && config.org.auth !== 'sf-cli') return undefined;

  let versionResult;
  try {
    versionResult = await sf.run(['--version'], { timeoutMs: config.org.timeoutMs });
  } catch (error) {
    if (error instanceof SfCliError && error.code === 'ENOENT')
      throw new SfCliError(`Salesforce CLI is not installed. ${sfInstallHint()}`);
    throw error;
  }

  const version = typeof versionResult.result === 'string' ? versionResult.result : '';
  const match = /(?:^|\/)\s*(\d+)\.(\d+)\.(\d+)/m.exec(version);
  if (!match)
    throw new SfCliError('Could not determine the Salesforce CLI version from `sf --version`.');
  if (compareVersions(match.slice(1, 4).map(Number), MINIMUM_SF_VERSION.split('.').map(Number)) < 0)
    throw new SfCliError(
      `Salesforce CLI ${MINIMUM_SF_VERSION} or newer is required; found ${match[1]}.${match[2]}.${match[3]}.`
    );

  const targetOrg = config.metrics.sfCli.targetOrg;
  if (config.org.auth !== 'sf-cli' && config.metrics.sfCli.session !== 'target-org')
    return { version: `${match[1]}.${match[2]}.${match[3]}` };
  if (!targetOrg)
    throw new SfCliError('metrics.sfCli.targetOrg is required for this Salesforce CLI session.');

  const args = ['org', 'display', '--target-org', targetOrg];
  if (config.org.auth === 'sf-cli') args.push('--verbose');
  args.push('--json');

  let result;
  try {
    result = await sf.run(args, { timeoutMs: config.org.timeoutMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Salesforce CLI authorization failed.';
    if (/scratch.{0,30}expir|expir.{0,30}scratch/i.test(message))
      throw new SfCliError(`The configured scratch org has expired: ${message}`);
    if (/insufficient[_ ]access|insufficient[_ ]privilege|permission/i.test(message))
      throw new SfCliError(`Insufficient Salesforce permissions for this org: ${message}`);
    if (
      /not authorized|no authorization|unauthenticated|invalid_session|expired.{0,20}token/i.test(
        message
      )
    )
      throw new SfCliError(`Salesforce CLI is not authorized for this org: ${message}`);
    throw new SfCliError(`Salesforce CLI could not access target org ${targetOrg}: ${message}`);
  }
  let org = parseOrgInfo(result.result);
  if (config.org.auth === 'sf-cli') {
    try {
      org = { ...org, accessToken: await readAccessToken(sf, targetOrg, config.org.timeoutMs) };
    } catch {
      // A display call refreshes an expired access token when the stored auth can refresh.
      await sf.run(['org', 'display', '--target-org', targetOrg, '--json'], {
        timeoutMs: config.org.timeoutMs,
      });
      org = { ...org, accessToken: await readAccessToken(sf, targetOrg, config.org.timeoutMs) };
    }
  }
  return { version: `${match[1]}.${match[2]}.${match[3]}`, org };
}

// Resolves the session plan based on the configured authentication method.
// For sf-cli: validates target org and returns a plan with refresh capability.
// For jwt: returns a plan referencing the preflight org info if available.
export async function resolveSessionPlan(
  config: RuntimeConfig,
  sf: SfRunner,
  preflight?: SfPreflight
): Promise<SessionPlan> {
  const { auth } = config.org;
  const { session, targetOrg, allowUserMismatch } = config.metrics.sfCli;
  if (auth === 'sf-cli') {
    const org = preflight?.org ?? (await assertSfCliUsable(config, sf))?.org;
    if (!targetOrg || !org?.accessToken)
      throw new SfCliError(
        'A valid metrics.sfCli.targetOrg with an active Salesforce CLI session is required.'
      );
    return {
      auth: 'sf-cli',
      sfSession: session,
      targetOrg,
      allowUserMismatch,
      org,
      async refresh() {
        const display = await sf.run(['org', 'display', '--target-org', targetOrg, '--json'], {
          timeoutMs: config.org.timeoutMs,
        });
        return {
          ...parseOrgInfo(display.result),
          accessToken: await readAccessToken(sf, targetOrg, config.org.timeoutMs),
        };
      },
    };
  }
  return {
    auth: 'jwt',
    sfSession: session,
    targetOrg,
    allowUserMismatch,
    ...(session === 'target-org' && preflight?.org ? { sfOrg: preflight.org } : {}),
  };
}

// Reads the access token for a target org using `sf org auth show-access-token`.
// Extracts the token from the JSON result; throws if not found.
async function readAccessToken(
  sf: SfRunner,
  targetOrg: string,
  timeoutMs: number
): Promise<string> {
  const result = await sf.run(
    ['org', 'auth', 'show-access-token', '--target-org', targetOrg, '--json'],
    { timeoutMs }
  );
  const value = result.result;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const token = (value as Record<string, unknown>)['accessToken'];
    if (typeof token === 'string' && token.length > 0) return token;
  }
  throw new SfCliError('Salesforce CLI did not provide an access token for the selected org.');
}

// Parses org info from Salesforce CLI JSON output into SfOrgInfo.
// Extracts instance URL, username, org ID, access token, user ID, and sandbox status.
// The `includeAccessToken` flag controls whether the access token is included in the result.
export function parseOrgInfo(value: unknown, includeAccessToken = false): SfOrgInfo {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new SfCliError('Salesforce CLI returned incomplete org information.');
  const record = value as Record<string, unknown>;
  const instanceUrl = firstString(record, ['instanceUrl', 'instanceURL']);
  const username = firstString(record, ['username', 'userName']);
  const orgId = firstString(record, ['orgId', 'id']);
  const accessToken = firstString(record, ['accessToken', 'access_token']);
  const userId = firstString(record, ['userId', 'userID']);
  const isSandbox = typeof record['isSandbox'] === 'boolean' ? record['isSandbox'] : undefined;
  if (!instanceUrl || !username || !orgId)
    throw new SfCliError('Salesforce CLI returned incomplete org identity information.');
  return {
    instanceUrl,
    username,
    orgId,
    ...(userId ? { userId } : {}),
    ...(isSandbox !== undefined ? { isSandbox } : {}),
    ...(includeAccessToken && accessToken ? { accessToken } : {}),
  };
}

// Helper that returns the first string value for any of the given keys in a record.
// Used org info parsing to handle both `instanceUrl` and `instanceURL`, etc.
function firstString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) if (typeof record[key] === 'string') return record[key] as string;
  return undefined;
}

// Compares two version number arrays lexicographically.
// Returns negative, zero, or positive based on whether left < left, equal, or > right.
function compareVersions(left: number[], right: number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// Fetches user info from Salesforce OAuth userinfo endpoint.
// Returns the username, org ID, and user ID. Throws SalesforceSessionExpiredError on 401.
export async function getUserInfo(
  instanceUrl: string,
  accessToken: string,
  timeoutMs: number
): Promise<{ username: string; orgId: string; userId: string }> {
  const response = await fetch(`${instanceUrl.replace(/\/$/, '')}/services/oauth2/userinfo`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => undefined);
  if (response?.status === 401) throw new SalesforceSessionExpiredError();
  if (!response?.ok)
    throw new Error(
      `Could not verify the Salesforce user identity (HTTP ${response?.status ?? 'network error'}).`
    );
  const value: unknown = await response.json().catch(() => undefined);
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Salesforce returned incomplete user identity information.');
  const record = value as Record<string, unknown>;
  const username = firstString(record, ['username', 'preferred_username']);
  const orgId = firstString(record, ['organization_id', 'organizationId']);
  const userId = firstString(record, ['user_id', 'userId', 'sub']);
  if (!username || !orgId || !userId)
    throw new Error('Salesforce returned incomplete user identity information.');
  return { username, orgId, userId };
}

// Retrieves the Salesforce server timestamp from the Date header of the userinfo response.
// Used for synchronizing local time with the org's server time.
export async function getSalesforceServerTime(
  instanceUrl: string,
  accessToken: string,
  timeoutMs: number
): Promise<number> {
  const response = await fetch(`${instanceUrl.replace(/\/$/, '')}/services/oauth2/userinfo`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => undefined);
  const date = response?.headers.get('date');
  const timestamp = date ? Date.parse(date) : Number.NaN;
  if (!response?.ok || !Number.isFinite(timestamp))
    throw new Error('Salesforce did not return a usable server timestamp.');
  return timestamp;
}

// Validates that the resolved org is a sandbox (or allows production orgs).
// Throws if the org is not a sandbox and allowProduction is false.
// Checks org sandbox status via a SOQL query and validates against CLI details.
export async function assertResolvedOrgIsSandbox(
  instanceUrl: string,
  accessToken: string,
  apiVersion: string,
  timeoutMs: number,
  allowProduction: boolean,
  cliIsSandbox?: boolean,
  forceCheck = false
): Promise<boolean | undefined> {
  if (allowProduction && cliIsSandbox === undefined && !forceCheck) return undefined;
  const url = new URL(`/services/data/v${apiVersion}/query`, instanceUrl);
  url.searchParams.set('q', 'SELECT IsSandbox FROM Organization LIMIT 1');
  let payload: unknown;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error();
    payload = await response.json();
  } catch {
    throw new Error(
      'Could not confirm that the resolved Salesforce org is a sandbox. Set org.allowProduction: true for production or Developer Edition orgs.'
    );
  }
  const records = (payload as { records?: Array<{ IsSandbox?: unknown }> }).records;
  const isSandbox = records?.[0]?.IsSandbox;
  if (typeof isSandbox !== 'boolean')
    throw new Error('Salesforce did not return the organization sandbox status.');
  if (!allowProduction && isSandbox !== true)
    throw new Error(
      'The resolved Salesforce org is not a sandbox. Set org.allowProduction: true for production or Developer Edition orgs.'
    );
  if (cliIsSandbox !== undefined && cliIsSandbox !== isSandbox)
    throw new Error('Salesforce CLI org details did not match the resolved Salesforce session.');
  return isSandbox;
}

// Creates a bridge Salesforce session running sf CLI in a temporary directory.
// Sets up env vars including the data dir and access token, handles signal cleanup on interrupt/termination.
// Returns a BridgeSfSession with target org, env, and async cleanup method.
export async function createBridgeSfSession(
  sf: SfRunner,
  accessToken: string,
  instanceUrl: string,
  timeoutMs: number
): Promise<BridgeSfSession> {
  const dataDir = await mkdtemp(join(tmpdir(), 'api-lens-sf-'));
  const targetOrg = `api-lens-${randomUUID().slice(0, 12)}`;
  const env: Record<string, string> = {
    SF_DATA_DIR: dataDir,
    // This alias is accepted by the installed plugin-auth implementation.
    [SFDX_ACCESS_TOKEN_ENV]: accessToken,
    ...(process.platform === 'linux' ? { SF_USE_GENERIC_UNIX_KEYCHAIN: 'true' } : {}),
  };
  let cleaned = false;
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= rm(dataDir, { recursive: true, force: true }).then(() => {
      cleaned = true;
    });
    return cleanupPromise;
  };
  const abort = (signal: NodeJS.Signals): void => {
    if (cleaned) return;
    void cleanup().finally(() => {
      process.removeListener(signal, onInt);
      process.removeListener(signal, onTerm);
      process.kill(process.pid, signal);
    });
  };
  const onInt = (): void => abort('SIGINT');
  const onTerm = (): void => abort('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  try {
    await chmod(dataDir, 0o700);
    await sf.run(
      [
        'org',
        'login',
        'access-token',
        '--instance-url',
        instanceUrl,
        '--no-prompt',
        '--alias',
        targetOrg,
        '--json',
      ],
      { env, timeoutMs }
    );
    return {
      targetOrg,
      env,
      async cleanup() {
        process.removeListener('SIGINT', onInt);
        process.removeListener('SIGTERM', onTerm);
        await cleanup();
      },
    };
  } catch (error) {
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    await cleanup();
    if (error instanceof SfCliError) throw error;
    throw new SfCliError(error instanceof Error ? error.message : String(error));
  }
}
