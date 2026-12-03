import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/config/schema.js';
import { createSessionHolder } from '../src/contract/session.js';
import { authenticate, fetchSoqlFixtures } from '../src/pipeline/steps/salesforce.js';
import type { SessionPlan } from '../src/sfcli/session.js';

const config = ConfigSchema.parse({ schemaVersion: 1 });
const plan: SessionPlan = {
  auth: 'jwt',
  sfSession: 'bridge',
  targetOrg: null,
  allowUserMismatch: false,
};
const tools = { emit: () => undefined, note: () => undefined };

let logins = 0;
let expireFirstToken = false;

beforeEach(() => {
  logins = 0;
  expireFirstToken = false;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  vi.stubEnv('SF_CONSUMER_KEY', 'key');
  vi.stubEnv('SF_USERNAME', 'user@example.com');
  vi.stubEnv('SF_PRIVATE_KEY', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: { headers?: Record<string, string> }) => {
      const url = String(input);
      if (url.includes('/services/oauth2/token')) {
        logins += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(
          JSON.stringify({
            access_token: `token${logins}`,
            instance_url: 'https://x.my.salesforce.com',
          })
        );
      }
      if (url.includes('IsSandbox'))
        return new Response(JSON.stringify({ records: [{ IsSandbox: true }] }));
      if (expireFirstToken && init?.headers?.['Authorization'] === 'Bearer token1')
        return new Response('[{"errorCode":"INVALID_SESSION_ID"}]', { status: 401 });
      return new Response(JSON.stringify({ totalSize: 1, done: true, records: [{ Id: '003X' }] }));
    })
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('shared Salesforce session', () => {
  it('logs in once for concurrent callers', async () => {
    const holder = createSessionHolder({ config, sessionPlan: plan });
    const sessions = await Promise.all([1, 2, 3, 4, 5].map(() => holder.get()));
    expect(logins).toBe(1);
    expect(new Set(sessions.map((s) => s.accessToken)).size).toBe(1);
  });

  it('shares one refresh between concurrent callers', async () => {
    const holder = createSessionHolder({ config, sessionPlan: plan });
    await holder.get();
    const [first, second] = await Promise.all([holder.refresh('token1'), holder.refresh('token1')]);
    expect(first).toBe(second);
    expect(logins).toBe(2);
    expect((await holder.refresh('token1')).accessToken).toBe('token2');
    expect(logins).toBe(2);
  });

  it('refreshes once and retries a fixture query rejected with 401', async () => {
    expireFirstToken = true;
    const holder = createSessionHolder({ config, sessionPlan: plan });
    const auth = await authenticate.run(
      { config, sessionPlan: plan, sessionHolder: holder },
      tools
    );
    const result = await fetchSoqlFixtures.run(
      {
        contract: { fixtures: { id: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } } },
        accessToken: auth.accessToken,
        instanceUrl: auth.instanceUrl,
        apiVersion: '61.0',
        config,
        sessionHolder: holder,
      },
      tools
    );
    expect(result.fixtures).toEqual({ id: '003X' });
    expect(logins).toBe(2);
  });

  it('without a holder every authenticate logs in on its own', async () => {
    await authenticate.run({ config, sessionPlan: plan }, tools);
    await authenticate.run({ config, sessionPlan: plan }, tools);
    expect(logins).toBe(2);
  });

  it('keeps the production guard and never exposes the token in the plan', async () => {
    const guarded = ConfigSchema.parse({ schemaVersion: 1, org: { allowProduction: false } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) =>
        String(input).includes('/services/oauth2/token')
          ? new Response(
              JSON.stringify({
                access_token: 'secret-token',
                instance_url: 'https://x.my.salesforce.com',
              })
            )
          : new Response(JSON.stringify({ records: [{ IsSandbox: false }] }))
      )
    );
    const holder = createSessionHolder({ config: guarded, sessionPlan: plan });
    await expect(holder.get()).rejects.toThrow(/not a sandbox/);
    expect(JSON.stringify(plan)).not.toContain('secret-token');
  });
});
