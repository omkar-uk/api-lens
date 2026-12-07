import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertUniqueContractIds,
  buildGeneratedWorkItems,
  filterContractWorkItems,
  untestedExitCode,
  type ContractWorkItem,
} from '../src/contract/work-items.js';
import { ConfigSchema } from '../src/config/schema.js';

const SPEC = `openapi: 3.0.3
info: { title: t, version: '1' }
paths:
  /services/apexrest/contacts/{contactId}:
    get:
      operationId: getContact
      responses: { '200': { description: ok } }
    put:
      operationId: updateContact
      responses: { '200': { description: ok } }
      requestBody:
        content:
          application/json:
            examples:
              valid: { value: { id: x } }
              invalid: { value: { id: '' } }
  /services/apexrest/orders/{orderId}:
    get:
      operationId: getOrder
      responses: { '200': { description: ok } }
`;

async function specDir() {
  const dir = await mkdtemp(join(tmpdir(), 'api-lens-src-'));
  await mkdir(join(dir, 'specs'));
  await writeFile(join(dir, 'specs/api.yaml'), SPEC);
  return dir;
}

function config(generate: Record<string, unknown>, safety: Record<string, unknown> = {}) {
  return ConfigSchema.parse({
    schemaVersion: 1,
    safety: { allowWriteMethods: true, ...safety },
    contracts: { source: 'generate' },
    generate: {
      specs: 'specs',
      fixtureDefaults: { contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
      ...generate,
    },
  });
}

describe('generate contract source', () => {
  it('builds work items and a coverage block', async () => {
    const dir = await specDir();
    const result = await buildGeneratedWorkItems(config({ methods: ['GET', 'PUT'] }), dir);
    expect(result.items.map((item) => item.name)).toEqual([
      'generated:getContact',
      'generated:updateContact > valid',
      'generated:updateContact > invalid',
    ]);
    expect(result.items[0]?.resolved?.origin).toEqual({
      kind: 'generate',
      detail: 'getContact',
    });
    expect(result.coverage).toEqual({
      total: 3,
      tested: 2,
      untested: [{ operation: 'getOrder', reason: expect.stringContaining('orderId') }],
    });
  });

  it('supports --case and --tag filters on generated items', async () => {
    const dir = await specDir();
    const { items } = await buildGeneratedWorkItems(config({ methods: ['PUT'] }), dir);
    expect(filterContractWorkItems(items, { cases: ['valid'], tags: [] }).matchedCases).toBe(1);
    expect(filterContractWorkItems(items, { cases: [], tags: ['generated'] }).matchedCases).toBe(2);
  });

  it('keeps write gating: write methods need safety.allowWriteMethods', async () => {
    const dir = await specDir();
    const gated = {
      ...config({ methods: ['GET'] }),
      generate: { ...config({}).generate, methods: ['PUT' as const] },
      safety: { ...config({}).safety, allowWriteMethods: false },
    };
    await expect(buildGeneratedWorkItems(gated, dir)).rejects.toThrow(/allowWriteMethods/);
  });

  it('rejects duplicate ids across sources', () => {
    const item = (name: string, kind: 'files' | 'generate'): ContractWorkItem => ({
      name,
      resolved: {
        id: name,
        origin: { kind, detail: name },
        contract: {} as never,
        specPath: '/s',
        tags: [],
        warnings: [],
      },
    });
    expect(() =>
      assertUniqueContractIds([item('a', 'files'), item('b', 'generate')])
    ).not.toThrow();
    expect(() =>
      assertUniqueContractIds([item('generated:x', 'generate'), item('generated:x', 'generate')])
    ).toThrow(/Duplicate contract id "generated:x"/);
  });

  it('exits 1 for untested operations only with failOnUntested', () => {
    const coverage = { total: 2, tested: 1, untested: [{ operation: 'a', reason: 'r' }] };
    expect(untestedExitCode(coverage, false)).toBe(0);
    expect(untestedExitCode(coverage, true)).toBe(1);
    expect(untestedExitCode({ ...coverage, untested: [] }, true)).toBe(0);
    expect(untestedExitCode(undefined, true)).toBe(0);
  });
});
