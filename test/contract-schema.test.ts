/**
 * test/contract-schema.test.ts
 *
 * Tests for the contract schema with `cases` and `table` keys.
 *
 * Covers:
 * - valid cases with body and patch (mutually exclusive)
 * - valid table with columns and rows
 * - valid table with file (CSV path)
 * - invalid: body and patch both present
 * - invalid: table needs rows or file
 * - invalid: duplicate case names (case-insensitive)
 * - existing contract still parses unchanged
 */

import { describe, it, expect } from 'vitest';
import { ContractSchema } from '../src/contract/schema.js';

// ---------------------------------------------------------------------------
// Minimal valid contract (no cases/table) — must parse as before
// ---------------------------------------------------------------------------

const BASE_CONTRACT = {
  spec: 'src/salesforce/contacts/contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts',
  method: 'POST',
};

// ---------------------------------------------------------------------------
// Valid: contract without cases or table (existing behaviour)
// ---------------------------------------------------------------------------

describe('Contract schema: no cases / no table', () => {
  it('parses a contract without cases or table (existing behaviour)', () => {
    const result = ContractSchema.safeParse(BASE_CONTRACT);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.cases).toBeUndefined();
      expect(result.data.table).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Valid: cases with body (replaces contract body)
// ---------------------------------------------------------------------------

describe('Contract schema: cases with body', () => {
  it('parses a contract with a case that has body', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'valid',
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with description', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'valid',
          description: 'A valid contact',
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with tags', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'valid',
          tags: ['positive', 'smoke'],
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with skip as boolean', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'skip-me',
          skip: true,
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with skip as reason string', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'skip-reason',
          skip: 'unrelated feature',
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with expectedStatus', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'expected-400',
          expectedStatus: 400,
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with validation override', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'valid',
          validation: { checkRequestBody: true },
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with thresholds override', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'valid',
          thresholds: { responseTimeMs: { warn: 100, fail: 500 } },
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with fixtures merged by name', () => {
    const contract = {
      ...BASE_CONTRACT,
      fixtures: {
        contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' },
      },
      cases: [
        {
          name: 'valid',
          fixtures: {
            contactId: { soql: 'SELECT Id FROM Contact WHERE Id = :id LIMIT 1', field: 'Id' },
          },
          body: { firstName: 'Arvind', lastName: 'Sharma', email: 'arvind@test.com' },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Valid: cases with patch (mutually exclusive with body)
// ---------------------------------------------------------------------------

describe('Contract schema: cases with patch', () => {
  it('parses a case with patch set', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'duplicate-email',
          patch: { set: { email: 'existing@test.com' } },
          expectedStatus: 400,
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with patch remove', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'missing-lastname',
          patch: { remove: ['lastName'] },
          expectedStatus: 400,
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a case with patch set using dotted paths', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'dup-email',
          patch: { set: { 'address.city': 'Pune' } },
          expectedStatus: 400,
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Invalid: body and patch both present (mutually exclusive)
// ---------------------------------------------------------------------------

describe('Contract schema: cases invalid combinations', () => {
  it('rejects a case with both body and patch', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'invalid',
          body: { firstName: 'Arvind' },
          patch: { set: { email: 'test@test.com' } },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Valid: table-driven cases
// ---------------------------------------------------------------------------

describe('Contract schema: table', () => {
  it('parses a table with columns and rows', () => {
    const contract = {
      ...BASE_CONTRACT,
      table: {
        columns: ['name', 'firstName', 'email', 'expectedStatus'],
        rows: [
          ['ok', 'Arvind', 'a@test.com', 200],
          ['bad email', 'Arvind', 'not-an-email', 400],
        ],
      },
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a table with a file path', () => {
    const contract = {
      ...BASE_CONTRACT,
      table: {
        columns: ['name', 'firstName', 'email', 'expectedStatus'],
        file: 'cases.csv',
      },
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });

  it('parses a table with single column', () => {
    const contract = {
      ...BASE_CONTRACT,
      table: {
        columns: ['expectedStatus'],
        rows: [[200], [400]],
      },
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Invalid: table needs rows or file
// ---------------------------------------------------------------------------

describe('Contract schema: table invalid combinations', () => {
  it('rejects a table without rows or file', () => {
    const contract = {
      ...BASE_CONTRACT,
      table: {
        columns: ['name', 'expectedStatus'],
      },
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Invalid: duplicate case names (case-insensitive)
// ---------------------------------------------------------------------------

describe('Contract schema: duplicate case names', () => {
  it('rejects duplicate case names (case-insensitive)', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        { name: 'Valid', body: { firstName: 'Arvind' } },
        { name: 'valid', body: { lastName: 'Sharma' } },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });

  it('rejects duplicate case names with different case', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        { name: 'FIRST', body: { firstName: 'Arvind' } },
        { name: 'first', body: { lastName: 'Sharma' } },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Invalid: unknown keys are rejected rather than silently dropped
// ---------------------------------------------------------------------------

describe('Contract schema: unknown keys', () => {
  it('rejects a case with misspelled keys', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'typo',
          expected_status: 400,
          patchh: { set: { email: 'test@test.com' } },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });

  it('rejects a table with an unknown key', () => {
    const contract = {
      ...BASE_CONTRACT,
      table: {
        columns: ['name'],
        rows: [['ok']],
        fileName: 'cases.csv',
      },
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });

  it('rejects a case fixture with an unknown key', () => {
    const contract = {
      ...BASE_CONTRACT,
      cases: [
        {
          name: 'bad fixture',
          fixtures: { contactId: { soql: 'SELECT Id FROM Contact', field: 'Id', extra: true } },
        },
      ],
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });

  it('rejects a contract fixture with an unknown key', () => {
    const contract = {
      ...BASE_CONTRACT,
      fixtures: { contactId: { soql: 'SELECT Id FROM Contact', field: 'Id', extra: true } },
    };
    const result = ContractSchema.safeParse(contract);
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Existing contract still parses unchanged
// ---------------------------------------------------------------------------

describe('Contract schema: existing contracts unchanged', () => {
  it('parses the POST contract unchanged', () => {
    const result = ContractSchema.safeParse({
      spec: 'src/salesforce/contacts/contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'POST',
    });
    expect(result.success).toBe(true);
  });

  it('parses the GET contract unchanged', () => {
    const result = ContractSchema.safeParse({
      spec: 'src/salesforce/contacts/contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts/{contactId}',
      method: 'GET',
    });
    expect(result.success).toBe(true);
  });

  it('parses the PUT contract unchanged', () => {
    const result = ContractSchema.safeParse({
      spec: 'src/salesforce/contacts/contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'PUT',
    });
    expect(result.success).toBe(true);
  });
});
