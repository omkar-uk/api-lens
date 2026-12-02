/**
 * test/contract-expand.test.ts
 *
 * Tests for pure contract case expansion (`expandContract`).
 */

import { describe, it, expect } from 'vitest';
import { expandContract, ContractExpansionError, templateValue } from '../src/contract/expand.js';
import { ContractSchema, type Contract } from '../src/contract/schema.js';

function makeBaseContract(overrides: Partial<Contract> = {}): Contract {
  return {
    spec: 'src/salesforce/contacts/contacts.v1.api.yaml',
    endpoint: '/services/apexrest/contacts',
    method: 'POST',
    fixtures: {},
    ...overrides,
  };
}

describe('expandContract: no cases and no table', () => {
  it('returns one default case with identical contract object content', () => {
    const contract = makeBaseContract({
      body: { firstName: 'Arvind', lastName: 'Sharma' },
      expectedStatus: 200,
      fixtures: { existing: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
      validation: { allowExtraFields: false },
      thresholds: { responseTimeMs: { warn: 500, fail: 1000 } },
    });

    const expanded = expandContract(contract);
    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toEqual({
      id: 'default',
      name: 'default',
      tags: [],
      contract,
    });
    expect('cases' in expanded[0]!.contract).toBe(false);
    expect('table' in expanded[0]!.contract).toBe(false);
  });

  it('strips undefined cases/table keys when returning default case', () => {
    const contract = makeBaseContract({
      body: { ok: true },
      cases: undefined,
      table: undefined,
    });

    const expanded = expandContract(contract);
    expect(expanded).toHaveLength(1);
    expect('cases' in expanded[0]!.contract).toBe(false);
    expect('table' in expanded[0]!.contract).toBe(false);
    expect(expanded[0]!.contract.body).toEqual({ ok: true });
  });
});

describe('expandContract: explicit cases', () => {
  it('expands cases in order, removing cases and table from output contracts', () => {
    const contract = makeBaseContract({
      body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
      expectedStatus: 200,
      cases: [
        { name: 'valid', tags: ['smoke'], skip: undefined },
        {
          name: 'replaced body',
          body: { firstName: 'Priya' },
          expectedStatus: 201,
          skip: true,
        },
        {
          name: 'skipped with reason',
          skip: 'pending Apex fix',
          tags: ['wip', 'negative'],
        },
      ],
    });

    const expanded = expandContract(contract);
    expect(expanded).toHaveLength(3);
    expect(expanded.map((c) => c.id)).toEqual(['valid', 'replaced body', 'skipped with reason']);
    expect(expanded.map((c) => c.name)).toEqual(['valid', 'replaced body', 'skipped with reason']);

    expect(expanded[0]!.tags).toEqual(['smoke']);
    expect(expanded[0]!.skipped).toBeUndefined();
    expect(expanded[0]!.contract.body).toEqual({
      firstName: 'Arvind',
      lastName: 'Sharma',
      email: 'arvind@test.com',
    });
    expect(expanded[0]!.contract.expectedStatus).toBe(200);

    expect(expanded[1]!.skipped).toBe(true);
    expect(expanded[1]!.tags).toEqual([]);
    expect(expanded[1]!.contract.body).toEqual({ firstName: 'Priya' });
    expect(expanded[1]!.contract.expectedStatus).toBe(201);

    expect(expanded[2]!.skipped).toBe('pending Apex fix');
    expect(expanded[2]!.tags).toEqual(['wip', 'negative']);

    for (const item of expanded) {
      expect('cases' in item.contract).toBe(false);
      expect('table' in item.contract).toBe(false);
    }
  });

  it('merges fixtures by name (case wins) and shallow-overrides validation and thresholds', () => {
    const contract = makeBaseContract({
      fixtures: {
        contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' },
        accountId: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' },
      },
      expectedStatus: 200,
      validation: {
        allowExtraFields: false,
        checkRequestBody: true,
      },
      thresholds: {
        responseTimeMs: { warn: 300, fail: 1000 },
      },
      cases: [
        {
          name: 'override case',
          fixtures: {
            contactId: {
              soql: "SELECT Id FROM Contact WHERE Email = 'x@y.com' LIMIT 1",
              field: 'Id',
            },
            leadId: { soql: 'SELECT Id FROM Lead LIMIT 1', field: 'Id' },
          },
          expectedStatus: 400,
          validation: {
            allowExtraFields: true,
          },
          thresholds: {
            responseTimeMs: { warn: 500, fail: 2000 },
          },
        },
        {
          name: 'validation expectedStatus override',
          validation: {
            expectedStatus: 422,
          },
        },
      ],
    });

    const expanded = expandContract(contract);
    expect(expanded[0]!.contract.fixtures).toEqual({
      contactId: { soql: "SELECT Id FROM Contact WHERE Email = 'x@y.com' LIMIT 1", field: 'Id' },
      accountId: { soql: 'SELECT Id FROM Account LIMIT 1', field: 'Id' },
      leadId: { soql: 'SELECT Id FROM Lead LIMIT 1', field: 'Id' },
    });
    expect(expanded[0]!.contract.expectedStatus).toBe(400);
    expect(expanded[0]!.contract.validation).toEqual({
      allowExtraFields: true,
      checkRequestBody: true,
    });
    expect(expanded[0]!.contract.thresholds).toEqual({
      responseTimeMs: { warn: 500, fail: 2000 },
    });

    // validation.expectedStatus override clears inherited top-level expectedStatus so schema remains valid
    expect(expanded[1]!.contract.expectedStatus).toBeUndefined();
    expect(expanded[1]!.contract.validation).toEqual({
      allowExtraFields: false,
      checkRequestBody: true,
      expectedStatus: 422,
    });
    expect(ContractSchema.safeParse(expanded[1]!.contract).success).toBe(true);
  });
});

describe('expandContract: patch semantics and security', () => {
  it('deep-clones base body and applies set (objects and numeric array segments) and remove', () => {
    const baseBody = {
      firstName: 'Arvind',
      lastName: 'Sharma',
      meta: { source: 'web', flags: ['a', 'b'] },
    };
    const contract = makeBaseContract({
      body: baseBody,
      cases: [
        {
          name: 'patched',
          patch: {
            set: {
              'meta.source': 'api',
              'meta.nested.created': true,
              'meta.flags.1': 'updated',
              'items.0.sku': 'SKU-1',
            },
            remove: ['lastName', 'meta.flags.0', 'missing.deep.path'],
          },
        },
        {
          name: 'untouched',
        },
      ],
    });

    const expanded = expandContract(contract);
    expect(expanded[0]!.contract.body).toEqual({
      firstName: 'Arvind',
      meta: {
        source: 'api',
        nested: { created: true },
        flags: ['updated'],
      },
      items: [{ sku: 'SKU-1' }],
    });

    // Base body and sibling case remain unmodified
    expect(baseBody).toEqual({
      firstName: 'Arvind',
      lastName: 'Sharma',
      meta: { source: 'web', flags: ['a', 'b'] },
    });
    expect(expanded[1]!.contract.body).toEqual(baseBody);
  });

  it('starts from empty object when contract has no base body and case uses patch', () => {
    const contract = makeBaseContract({
      cases: [
        {
          name: 'patch-no-base',
          patch: { set: { 'user.name': 'Alice' } },
        },
      ],
    });

    const expanded = expandContract(contract);
    expect(expanded[0]!.contract.body).toEqual({ user: { name: 'Alice' } });
  });

  it.each([
    '__proto__',
    'constructor',
    'prototype',
    'a.__proto__.b',
    'a.constructor',
    'prototype.x',
  ])('rejects forbidden path segment "%s" in patch.set', (badPath) => {
    const contract = makeBaseContract({
      body: { a: {} },
      cases: [{ name: 'bad', patch: { set: { [badPath]: 'evil' } } }],
    });
    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
  });

  it.each([
    '__proto__',
    'constructor',
    'prototype',
    'a.__proto__.b',
    'a.constructor',
    'prototype.x',
  ])('rejects forbidden path segment "%s" in patch.remove', (badPath) => {
    const contract = makeBaseContract({
      body: { a: {} },
      cases: [{ name: 'bad', patch: { remove: [badPath] } }],
    });
    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
  });

  it('rejects non-numeric segment on an array in patch.set', () => {
    const contract = makeBaseContract({
      body: { items: ['a'] },
      cases: [{ name: 'bad', patch: { set: { 'items.foo': 'b' } } }],
    });
    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
  });
});

describe('expandContract: explicit cases without a table', () => {
  it('rejects unescaped placeholders instead of sending them literally', () => {
    const contract = makeBaseContract({
      body: { email: '${email}' },
      cases: [{ name: 'bad placeholder' }],
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
    expect(() => expandContract(contract)).toThrow(/placeholders are only filled for table rows/);
  });

  it('resolves $${ escapes to a literal ${', () => {
    const contract = makeBaseContract({
      body: { literal: '$${email}' },
      cases: [{ name: 'escaped' }],
    });

    const expanded = expandContract(contract);
    expect(expanded[0]!.contract.body).toEqual({ literal: '${email}' });
  });
});

describe('expandContract: table expansion and templating', () => {
  it('expands table rows after cases with special columns and typed substitution', () => {
    const contract = makeBaseContract({
      body: {
        firstName: '${firstName}',
        greeting: 'Hello ${firstName}!',
        count: '${count}',
        active: '${active}',
        note: '${note}',
        escaped: '$${firstName} and prefix $${unknownCol}',
        fixtureRef: '{contactId}',
        mixed: '${firstName}/{contactId}',
        nested: [{ flag: '${active}' }],
      },
      expectedStatus: 200,
      cases: [{ name: 'explicit first' }],
      table: {
        columns: ['name', 'firstName', 'count', 'active', 'note', 'expectedStatus', 'tags'],
        rows: [
          ['ok row', 'Arvind', 42, true, null, 201, 'smoke, positive'],
          [null, 'Priya', 0, false, 'hello', null, 'negative'],
        ],
      },
    });

    const expanded = expandContract(contract);
    expect(expanded).toHaveLength(4);
    expect(expanded.map((c) => c.name)).toEqual([
      'explicit first [ok row]',
      'explicit first [row 2]',
      'ok row',
      'row 2',
    ]);

    // Explicit cases are templates too: each row fills the base body.
    expect(expanded[0]!.contract.body).toMatchObject({
      firstName: 'Arvind',
      greeting: 'Hello Arvind!',
      count: 42,
      active: true,
      note: null,
    });
    expect(expanded[1]!.contract.body).toMatchObject({
      firstName: 'Priya',
      greeting: 'Hello Priya!',
      count: 0,
      active: false,
      note: 'hello',
    });

    const row1 = expanded[2]!;
    expect(row1.id).toBe('ok row');
    expect(row1.tags).toEqual(['smoke', 'positive']);
    expect(row1.contract.expectedStatus).toBe(201);
    expect(row1.contract.body).toEqual({
      firstName: 'Arvind',
      greeting: 'Hello Arvind!',
      count: 42,
      active: true,
      note: null,
      escaped: '${firstName} and prefix ${unknownCol}',
      fixtureRef: '{contactId}',
      mixed: 'Arvind/{contactId}',
      nested: [{ flag: true }],
    });

    const row2 = expanded[3]!;
    expect(row2.id).toBe('row 2');
    expect(row2.tags).toEqual(['negative']);
    expect(row2.contract.expectedStatus).toBe(200);
    expect(row2.contract.body).toEqual({
      firstName: 'Priya',
      greeting: 'Hello Priya!',
      count: 0,
      active: false,
      note: 'hello',
      escaped: '${firstName} and prefix ${unknownCol}',
      fixtureRef: '{contactId}',
      mixed: 'Priya/{contactId}',
      nested: [{ flag: false }],
    });
  });

  it('templates base body and patch.set values for an explicit case with one table row', () => {
    const contract = makeBaseContract({
      body: { firstName: '${firstName}', email: 'base@test.com' },
      cases: [
        {
          name: 'patched',
          patch: {
            set: {
              email: '${email}',
              note: 'Hello ${firstName}',
              count: '${count}',
            },
          },
        },
      ],
      table: {
        columns: ['name', 'firstName', 'email', 'note', 'count'],
        rows: [['only row', 'Arvind', 'a@test.com', 'ignored', 42]],
      },
    });

    const expanded = expandContract(contract);
    expect(expanded).toHaveLength(2);

    const patched = expanded[0]!;
    expect(patched.id).toBe('patched');
    expect(patched.name).toBe('patched');
    expect(patched.contract.body).toEqual({
      firstName: 'Arvind',
      email: 'a@test.com',
      note: 'Hello Arvind',
      count: 42,
    });
    expect(JSON.stringify(patched.contract.body)).not.toContain('${');
  });

  it('templates an explicit case body with table values', () => {
    const contract = makeBaseContract({
      body: { ignored: true },
      cases: [
        {
          name: 'replaced',
          body: { firstName: '${firstName}', count: '${count}' },
        },
      ],
      table: {
        columns: ['name', 'firstName', 'count'],
        rows: [['only row', 'Priya', 7]],
      },
    });

    const expanded = expandContract(contract);
    expect(expanded[0]!.contract.body).toEqual({ firstName: 'Priya', count: 7 });
  });

  it('expands explicit cases once per table row when there are multiple rows', () => {
    const contract = makeBaseContract({
      body: { firstName: '${firstName}' },
      cases: [
        {
          name: 'patched',
          patch: { set: { email: '${email}' } },
        },
      ],
      table: {
        columns: ['name', 'firstName', 'email'],
        rows: [
          ['first row', 'Arvind', 'a@test.com'],
          ['second row', 'Priya', 'p@test.com'],
        ],
      },
    });

    const expanded = expandContract(contract);
    expect(expanded.map((c) => c.name)).toEqual([
      'patched [first row]',
      'patched [second row]',
      'first row',
      'second row',
    ]);
    expect(expanded[0]!.contract.body).toEqual({ firstName: 'Arvind', email: 'a@test.com' });
    expect(expanded[1]!.contract.body).toEqual({ firstName: 'Priya', email: 'p@test.com' });
  });

  it('defaults table row names to 1-based "row N" when name column is absent', () => {
    const contract = makeBaseContract({
      body: { email: '${email}' },
      table: {
        columns: ['email'],
        rows: [['a@test.com'], ['b@test.com']],
      },
    });

    const expanded = expandContract(contract);
    expect(expanded.map((c) => c.id)).toEqual(['row 1', 'row 2']);
    expect(expanded.map((c) => c.name)).toEqual(['row 1', 'row 2']);
  });

  it('throws ContractExpansionError naming an unknown template column', () => {
    const contract = makeBaseContract({
      body: { firstName: '${missingCol}' },
      table: {
        columns: ['name', 'email'],
        rows: [['r1', 'a@test.com']],
      },
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
    expect(() => expandContract(contract)).toThrow(/missingCol/);
  });

  it('throws ContractExpansionError for unknown column inside a longer string', () => {
    const contract = makeBaseContract({
      body: { greeting: 'hi ${nope}' },
      table: {
        columns: ['name'],
        rows: [['r1']],
      },
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
    expect(() => expandContract(contract)).toThrow(/nope/);
  });

  it('throws ContractExpansionError when table has no rows loaded', () => {
    const contract = makeBaseContract({
      body: { email: '${email}' },
      table: {
        columns: ['email'],
        file: 'cases.csv',
      },
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
  });

  it('throws ContractExpansionError when row cell count mismatches columns length', () => {
    const contract = makeBaseContract({
      body: { email: '${email}' },
      table: {
        columns: ['name', 'email'],
        rows: [['only-one']],
      },
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
  });

  it('templateValue handles patch.set-like objects cleanly', () => {
    const vars = new Map<string, string | number | boolean | null>([
      ['email', 'a@test.com'],
      ['age', 30],
    ]);
    expect(templateValue({ 'user.email': '${email}', 'user.age': '${age}' }, vars)).toEqual({
      'user.email': 'a@test.com',
      'user.age': 30,
    });
  });
});

describe('expandContract: duplicate case names', () => {
  it('throws ContractExpansionError naming duplicate within cases', () => {
    const contract = makeBaseContract({
      cases: [{ name: 'Valid' }, { name: 'valid' }],
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
    expect(() => expandContract(contract)).toThrow(/valid/i);
  });

  it('throws ContractExpansionError naming duplicate within table rows', () => {
    const contract = makeBaseContract({
      body: { email: '${email}' },
      table: {
        columns: ['name', 'email'],
        rows: [
          ['dupCase', 'a@test.com'],
          ['dupCase', 'b@test.com'],
        ],
      },
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
    expect(() => expandContract(contract)).toThrow(/dupCase/);
  });

  it('throws ContractExpansionError naming duplicate across cases and table', () => {
    const contract = makeBaseContract({
      body: { email: '${email}' },
      cases: [{ name: 'row 1' }],
      table: {
        columns: ['email'],
        rows: [['a@test.com']],
      },
    });

    expect(() => expandContract(contract)).toThrow(ContractExpansionError);
    expect(() => expandContract(contract)).toThrow(/row 1/);
  });
});
