import { describe, it, expect } from 'vitest';
import { ContractSchema } from '../src/contract/schema.js';

describe('debug table', () => {
  it('diagnose table with file', () => {
    const contract = {
      spec: 'src/salesforce/contacts/contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'POST',
      table: {
        columns: ['name', 'firstName', 'email', 'expectedStatus'],
        file: 'cases.csv',
      },
    };
    const result = ContractSchema.safeParse(contract);
    console.log('Success:', result.success);
    if (!result.success) {
      console.log('Issues:', JSON.stringify(result.error.issues, null, 2));
    }
    expect(result.success).toBe(true);
  });
});
