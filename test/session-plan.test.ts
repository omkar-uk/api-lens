import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';

vi.mock('../src/auth/jwt.js', () => ({
  loadAuthOptionsFromEnv: vi.fn(() => ({ consumerKey: 'test', username: 'api@example.test' })),
  getAuthCredentials: vi.fn(async () => ({
    accessToken: '00D000000000001AAA!jwt-secret-token',
    instanceUrl: 'https://tested.my.salesforce.com',
    tokenType: 'Bearer',
    expiresIn: 3600,
  })),
}));

import { getAuthCredentials } from '../src/auth/jwt.js';
import { authenticate } from '../src/pipeline/steps/salesforce.js';
import { resolveSessionPlan, type SessionPlan, type SfPreflight } from '../src/sfcli/session.js';
import type { SfRunner } from '../src/sfcli/runner.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.clearAllMocks();
});

describe('resolved Salesforce session authentication', () => {
  it('runs the production guard for JWT bridge and matching target-org sessions', async () => {
    installFetch({ username: 'api@example.test', orgId: '00D000000000001AAA' });
    const bridgeConfig = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: true },
      org: { allowProduction: true },
    });
    const bridge = await authenticate.run(
      { config: bridgeConfig, sessionPlan: jwtPlan('bridge') },
      tools
    );
    expect(bridge.identity).toMatchObject({
      username: 'api@example.test',
      orgId: '00D000000000001AAA',
      userId: '005000000000001AAA',
    });
    expect(queryCount()).toBe(1);

    installFetch({ username: 'api@example.test', orgId: '00D000000000001AAA' });
    const targetConfig = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: true, sfCli: { session: 'target-org', targetOrg: 'qa' } },
      org: { allowProduction: true },
    });
    const target = await authenticate.run(
      { config: targetConfig, sessionPlan: jwtPlan('target-org') },
      tools
    );
    expect(target.authWarnings).toEqual([]);
    expect(queryCount()).toBe(1);
  });

  it('names both users on mismatch and warns when mismatch is explicitly allowed', async () => {
    installFetch({ username: 'api@example.test', orgId: '00D000000000009AAA' });
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      metrics: { enabled: true, sfCli: { session: 'target-org', targetOrg: 'qa' } },
      org: { allowProduction: true },
    });
    const mismatch = jwtPlan('target-org');
    if (mismatch.auth !== 'jwt') throw new Error('Expected JWT session plan.');
    mismatch.sfOrg = {
      username: 'cli@example.test',
      orgId: '00D000000000001AAA',
      instanceUrl: 'https://tested.my.salesforce.com',
    };

    const mismatchError = await authenticate
      .run({ config, sessionPlan: mismatch }, tools)
      .catch((error: unknown) => error);
    expect(mismatchError).toBeInstanceOf(Error);
    expect((mismatchError as Error).message).toMatch(/api@example\.test.*cli@example\.test/);
    expect((mismatchError as Error).message).not.toContain('jwt-secret-token');
    expect(queryCount()).toBe(0);

    const allowed = { ...mismatch, allowUserMismatch: true };
    const result = await authenticate.run({ config, sessionPlan: allowed }, tools);
    expect(result.authWarnings[0]?.message).toContain('cli@example.test');
    expect(result.metricsAttributionBestEffort).toBe(true);
    expect(queryCount()).toBe(1);
  });

  it('uses sf-cli credentials without reading JWT env and checks its org', async () => {
    installFetch({ username: 'cli@example.test', orgId: '00D000000000001AAA' });
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      org: { auth: 'sf-cli', allowProduction: true },
      metrics: { sfCli: { session: 'target-org', targetOrg: 'qa' } },
    });
    const plan: SessionPlan = {
      auth: 'sf-cli',
      sfSession: 'target-org',
      targetOrg: 'qa',
      allowUserMismatch: false,
      org: {
        accessToken: '00D000000000001AAA!cli-secret-token',
        instanceUrl: 'https://tested.my.salesforce.com',
        username: 'cli@example.test',
        orgId: '00D000000000001AAA',
      },
    };
    const result = await authenticate.run({ config, sessionPlan: plan }, tools);
    expect(result.sessionPlan).toBe(plan);
    expect(result.identity?.username).toBe('cli@example.test');
    expect(queryCount()).toBe(1);
    expect(getAuthCredentials).not.toHaveBeenCalled();
  });

  it('refreshes an expired sf-cli token with one display call and rereads it', async () => {
    const calls: string[][] = [];
    const sf: SfRunner = {
      async run(args) {
        calls.push(args);
        if (args[1] === 'display')
          return {
            status: 0,
            result: {
              instanceUrl: 'https://tested.my.salesforce.com',
              username: 'cli@example.test',
              orgId: '00D000000000001AAA',
            },
          };
        return { status: 0, result: { accessToken: '00D000000000001AAA!fresh-token' } };
      },
    };
    const config = ConfigSchema.parse({
      schemaVersion: 1,
      org: { auth: 'sf-cli', allowProduction: true },
      metrics: { sfCli: { targetOrg: 'qa' } },
    });
    const preflight: SfPreflight = {
      version: '2.156.8',
      org: {
        accessToken: '00D000000000001AAA!expired-token',
        instanceUrl: 'https://tested.my.salesforce.com',
        username: 'cli@example.test',
        orgId: '00D000000000001AAA',
      },
    };
    const plan = await resolveSessionPlan(config, sf, preflight);
    let userInfoReads = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/services/oauth2/userinfo')) {
        userInfoReads += 1;
        if (userInfoReads === 1) return new Response('', { status: 401 });
        return new Response(
          JSON.stringify({
            username: 'cli@example.test',
            organization_id: '00D000000000001AAA',
            user_id: '005000000000001AAA',
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ records: [{ IsSandbox: true }] }), { status: 200 });
    }) as typeof fetch;
    const result = await authenticate.run({ config, sessionPlan: plan }, tools);
    expect(result.accessToken).toBe('00D000000000001AAA!fresh-token');
    expect(result.sessionPlan.auth === 'sf-cli' && result.sessionPlan.org.accessToken).toBe(
      '00D000000000001AAA!fresh-token'
    );
    expect(userInfoReads).toBe(2);
    expect(calls.map((args) => args.slice(0, 2))).toEqual([
      ['org', 'display'],
      ['org', 'auth'],
    ]);
    expect(JSON.stringify(calls)).not.toContain('fresh-token');
  });
});

function jwtPlan(session: 'bridge' | 'target-org'): SessionPlan {
  return {
    auth: 'jwt',
    sfSession: session,
    targetOrg: session === 'target-org' ? 'qa' : null,
    allowUserMismatch: false,
    ...(session === 'target-org'
      ? {
          sfOrg: {
            username: 'api@example.test',
            orgId: '00D000000000001AAA',
            instanceUrl: 'https://tested.my.salesforce.com',
          },
        }
      : {}),
  };
}

const tools = { emit: () => undefined, note: () => undefined };

function installFetch(user: { username: string; orgId: string }): void {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/services/oauth2/userinfo'))
      return new Response(
        JSON.stringify({
          username: user.username,
          organization_id: user.orgId,
          user_id: '005000000000001AAA',
        }),
        { status: 200, headers: { date: new Date('2026-11-30T12:00:00Z').toUTCString() } }
      );
    if (url.includes('/services/data/') && url.includes('/query?'))
      return new Response(JSON.stringify({ records: [{ IsSandbox: true }] }), { status: 200 });
    throw new Error(`Unexpected test fetch: ${url}`);
  }) as typeof fetch;
}

function queryCount(): number {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(
      ([input]) => String(input).includes('/services/data/') && String(input).includes('/query?')
    ).length;
}
