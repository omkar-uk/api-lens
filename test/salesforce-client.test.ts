/**
 * test/salesforce-client.test.ts
 *
 * Tests for src/salesforce/client.ts
 *
 * Covers:
 * - fetchFixtures: success, HTTP failure, no records (NoTestDataError), invalid JSON
 * - fillPathVariables: substitution, missing fixture
 * - fillBodyVariables: string substitution, nested, missing fixture
 * - callApexRest: GET, POST with body, network failure, timeout, 4xx/5xx preserved
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchFixtures,
  fillPathVariables,
  fillBodyVariables,
  callApexRest,
  NoTestDataError,
} from '../src/salesforce/client.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSoqlResponse(records: Record<string, unknown>[]) {
  return {
    totalSize: records.length,
    done: true,
    records,
  };
}

function mockFetch(response: {
  ok: boolean;
  status: number;
  body: string;
  headers?: Record<string, string>;
}) {
  return vi.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status,
    headers: new Headers(response.headers ?? {}),
    text: () => Promise.resolve(response.body),
    json: () => Promise.resolve(JSON.parse(response.body)),
  });
}

const BASE_CONFIG = {
  accessToken: 'test-token',
  instanceUrl: 'https://test.salesforce.com',
  apiVersion: '61.0',
};

// ---------------------------------------------------------------------------
// fetchFixtures
// ---------------------------------------------------------------------------

describe('fetchFixtures', () => {
  let globalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    globalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = globalFetch;
  });

  it('returns fixture values for a successful SOQL query', async () => {
    const record = { attributes: { type: 'Contact', url: '/...' }, Id: '003XXXXXXXXXXXX' };
    globalThis.fetch = mockFetch({
      ok: true,
      status: 200,
      body: JSON.stringify(makeSoqlResponse([record])),
    });

    const result = await fetchFixtures(
      { contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
      BASE_CONFIG
    );

    expect(result).toEqual({ contactId: '003XXXXXXXXXXXX' });
  });

  it('reports fixture SOQL elapsed time and returned rows to an optional callback', async () => {
    const record = { Id: '001000000000001AAA' };
    globalThis.fetch = mockFetch({
      ok: true,
      status: 200,
      body: JSON.stringify(makeSoqlResponse([record])),
    });
    const onQuery = vi.fn();

    await fetchFixtures(
      { accountId: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' } },
      BASE_CONFIG,
      undefined,
      onQuery
    );

    expect(onQuery).toHaveBeenCalledOnce();
    expect(onQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        fixture: 'accountId',
        query: 'SELECT Id FROM Account LIMIT 1',
        rows: 1,
        completed: true,
      })
    );
    expect(onQuery.mock.calls[0]?.[0].elapsedMs).toEqual(expect.any(Number));
  });

  it('throws NoTestDataError when SOQL returns 0 records', async () => {
    globalThis.fetch = mockFetch({
      ok: true,
      status: 200,
      body: JSON.stringify(makeSoqlResponse([])),
    });

    await expect(
      fetchFixtures(
        { accountId: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' } },
        BASE_CONFIG
      )
    ).rejects.toThrow(NoTestDataError);
  });

  it('throws when the SOQL HTTP call fails', async () => {
    globalThis.fetch = mockFetch({
      ok: false,
      status: 401,
      body: '[{"errorCode":"INVALID_SESSION_ID"}]',
    });

    await expect(
      fetchFixtures({ x: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' } }, BASE_CONFIG)
    ).rejects.toThrow(/SOQL query failed/);
  });

  it('throws when the requested field is missing from the record', async () => {
    const record = { attributes: { type: 'Contact', url: '/...' }, Name: 'Test' };
    globalThis.fetch = mockFetch({
      ok: true,
      status: 200,
      body: JSON.stringify(makeSoqlResponse([record])),
    });

    await expect(
      fetchFixtures({ x: { soql: 'SELECT Name FROM Contact LIMIT 1', field: 'Id' } }, BASE_CONFIG)
    ).rejects.toThrow(/Field 'Id' not found/);
  });

  it('throws when Salesforce returns invalid JSON', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('not-json'),
      json: () => Promise.reject(new SyntaxError('Unexpected token')),
    });

    await expect(
      fetchFixtures({ x: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' } }, BASE_CONFIG)
    ).rejects.toThrow(/invalid JSON/);
  });
});

// ---------------------------------------------------------------------------
// fillPathVariables
// ---------------------------------------------------------------------------

describe('fillPathVariables', () => {
  it('replaces a single path variable', () => {
    expect(fillPathVariables('/contacts/{contactId}', { contactId: 'abc123' })).toBe(
      '/contacts/abc123'
    );
  });

  it('replaces multiple path variables', () => {
    expect(
      fillPathVariables('/orgs/{orgId}/users/{userId}', { orgId: 'org1', userId: 'user2' })
    ).toBe('/orgs/org1/users/user2');
  });

  it('URL-encodes special characters', () => {
    expect(fillPathVariables('/items/{id}', { id: 'a b+c' })).toBe('/items/a%20b%2Bc');
  });

  it('throws when a placeholder has no fixture value', () => {
    expect(() => fillPathVariables('/contacts/{contactId}', {})).toThrow(
      /Missing fixture value for path parameter 'contactId'/
    );
  });

  it('leaves a path with no placeholders unchanged', () => {
    expect(fillPathVariables('/services/apexrest/contacts', {})).toBe(
      '/services/apexrest/contacts'
    );
  });
});

// ---------------------------------------------------------------------------
// fillBodyVariables
// ---------------------------------------------------------------------------

describe('fillBodyVariables', () => {
  it('replaces a single string placeholder', () => {
    const result = fillBodyVariables({ id: '{contactId}' }, { contactId: '003XXX' });
    expect(result).toEqual({ id: '003XXX' });
  });

  it('leaves non-placeholder strings unchanged', () => {
    const result = fillBodyVariables({ name: 'Arvind Sharma' }, {});
    expect(result).toEqual({ name: 'Arvind Sharma' });
  });

  it('replaces multiple placeholders in one body', () => {
    const result = fillBodyVariables(
      { id: '{contactId}', email: '{email}', phone: '9999999999' },
      { contactId: '003XXX', email: 'a@b.com' }
    );
    expect(result).toEqual({ id: '003XXX', email: 'a@b.com', phone: '9999999999' });
  });

  it('handles nested object bodies recursively', () => {
    const result = fillBodyVariables({ outer: { inner: '{val}' } }, { val: 'hello' });
    expect(result).toEqual({ outer: { inner: 'hello' } });
  });

  it('handles array values', () => {
    const result = fillBodyVariables({ ids: ['{id1}', '{id2}'] }, { id1: 'a', id2: 'b' });
    expect(result).toEqual({ ids: ['a', 'b'] });
  });

  it('preserves numbers and booleans unchanged', () => {
    const result = fillBodyVariables({ count: 42, active: true }, {});
    expect(result).toEqual({ count: 42, active: true });
  });

  it('throws when a body placeholder has no matching fixture', () => {
    expect(() => fillBodyVariables({ id: '{missing}' }, {})).toThrow(
      /Missing fixture value for body placeholder '\{missing\}'/
    );
  });
});

// ---------------------------------------------------------------------------
// callApexRest
// ---------------------------------------------------------------------------

describe('callApexRest', () => {
  let globalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    globalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = globalFetch;
  });

  const BASE = {
    instanceUrl: 'https://test.salesforce.com',
    endpoint: '/services/apexrest/contacts',
    method: 'GET' as const,
    accessToken: 'token-abc',
  };

  it('returns statusCode, body, and responseTime for a successful GET', async () => {
    const responseBody = JSON.stringify({ id: '003XXX' });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'Sforce-Limit-Info': 'api-usage=1234/5000; api-bursts=1/750' }),
      text: () => Promise.resolve(responseBody),
    });

    const result = await callApexRest(BASE);

    expect(result.statusCode).toBe(200);
    expect(result.body).toBe(responseBody);
    expect(typeof result.responseTime).toBe('number');
    expect(result.responseTime).toBeGreaterThanOrEqual(0);
    expect(result.apiUsage).toEqual({ used: 1234, limit: 5000 });
  });

  it('omits API usage when the Salesforce response header is missing or malformed', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'Sforce-Limit-Info': 'api-bursts=1/750' }),
      text: () => Promise.resolve('{}'),
    });
    await expect(callApexRest(BASE)).resolves.toMatchObject({ statusCode: 200 });
    await expect(callApexRest(BASE)).resolves.not.toHaveProperty('apiUsage');
  });

  it('sends a JSON body for POST requests', async () => {
    const capturedRequests: RequestInit[] = [];
    globalThis.fetch = vi.fn().mockImplementation((_url: unknown, init: RequestInit) => {
      capturedRequests.push(init);
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') });
    });

    await callApexRest({
      ...BASE,
      method: 'POST',
      body: { id: '003XXX', firstName: 'Arvind' },
    });

    expect(capturedRequests).toHaveLength(1);
    const sentInit = capturedRequests[0];
    expect(sentInit?.body).toBe(JSON.stringify({ id: '003XXX', firstName: 'Arvind' }));
    expect((sentInit?.headers as Record<string, string>)?.['Content-Type']).toBe(
      'application/json'
    );
  });

  it('preserves HTTP 4xx error responses instead of throwing', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: () => Promise.resolve('{"message":"Bad Request"}'),
    });

    const result = await callApexRest(BASE);
    expect(result.statusCode).toBe(400);
    expect(result.body).toBe('{"message":"Bad Request"}');
  });

  it('preserves HTTP 500 error responses instead of throwing', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('Internal Server Error'),
    });

    const result = await callApexRest(BASE);
    expect(result.statusCode).toBe(500);
  });

  it('throws on network failure', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(callApexRest(BASE)).rejects.toThrow(/Network error/);
  });

  it('throws on timeout', async () => {
    const timeoutError = Object.assign(
      new DOMException('The operation timed out.', 'TimeoutError')
    );
    globalThis.fetch = vi.fn().mockRejectedValue(timeoutError);

    await expect(callApexRest(BASE)).rejects.toThrow(/timed out/);
  });

  it('does not send Content-Type for GET requests without a body', async () => {
    const capturedRequests: RequestInit[] = [];
    globalThis.fetch = vi.fn().mockImplementation((_url: unknown, init: RequestInit) => {
      capturedRequests.push(init);
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('{}') });
    });

    await callApexRest(BASE);

    const sentInit = capturedRequests[0];
    expect((sentInit?.headers as Record<string, string>)?.['Content-Type']).toBeUndefined();
  });
});
