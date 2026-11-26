/**
 * test/validator-schema.test.ts
 *
 * Tests for src/validator/schema.ts
 *
 * Covers:
 * - validateRoute: path found, path missing, method missing
 * - validateResponse: valid response, invalid response, 204, undocumented status,
 *   empty body with schema, no schema, bad JSON, nullable fields
 */

import { describe, it, expect } from 'vitest';
import { validateRoute, validateResponse } from '../src/validator/schema.js';
import type { OpenAPI } from 'openapi-types';

// ---------------------------------------------------------------------------
// Minimal OpenAPI spec fixture
// ---------------------------------------------------------------------------

const TEST_SPEC: OpenAPI.Document = {
  openapi: '3.0.3',
  info: { title: 'Test', version: '1.0.0' },
  paths: {
    '/services/apexrest/contacts': {
      post: {
        operationId: 'submitContact',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id', 'name'],
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                    age: { type: 'number' },
                  },
                },
              },
            },
          },
          '204': { description: 'No content' },
          '400': {
            description: 'Bad request',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { message: { type: 'string' } },
                },
              },
            },
          },
          '200_no_schema': { description: 'Response with no content schema' },
        },
      },
      get: {
        operationId: 'getContacts',
        responses: {
          '200': {
            description: 'OK',
            // No content/schema — any body is valid
          },
        },
      },
    },
    '/services/apexrest/items/{itemId}': {
      get: {
        operationId: 'getItem',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    value: { type: 'number', nullable: true },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as unknown as OpenAPI.Document;

// ---------------------------------------------------------------------------
// validateRoute
// ---------------------------------------------------------------------------

describe('validateRoute', () => {
  it('returns ok:true when path and method exist', () => {
    const result = validateRoute(TEST_SPEC, '/services/apexrest/contacts', 'POST');
    expect(result.ok).toBe(true);
  });

  it('returns ok:false when path does not exist', () => {
    const result = validateRoute(TEST_SPEC, '/nonexistent', 'GET');
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/not found/);
  });

  it('returns ok:false when method does not exist for path', () => {
    const result = validateRoute(TEST_SPEC, '/services/apexrest/contacts', 'DELETE');
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Method "DELETE" not documented/);
  });

  it('is case-insensitive for the HTTP method', () => {
    const result = validateRoute(TEST_SPEC, '/services/apexrest/contacts', 'get');
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// validateResponse
// ---------------------------------------------------------------------------

describe('validateResponse', () => {
  it('returns valid:true when response body matches the schema', () => {
    const body = JSON.stringify({ id: '003XXX', name: 'Arvind' });
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 200, body);
    expect(result.valid).toBe(true);
  });

  it('returns errors when required fields are missing', () => {
    const body = JSON.stringify({ id: '003XXX' }); // missing "name"
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 200, body);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.contractFailure).toBe(true);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors.some((e) => e.message.includes('required'))).toBe(true);
    }
  });

  it('returns errors when a field has the wrong type', () => {
    const body = JSON.stringify({ id: '003XXX', name: 'Arvind', age: 'not-a-number' });
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 200, body);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      const ageError = result.errors.find((e) => e.field.includes('age'));
      expect(ageError).toBeDefined();
      expect(ageError?.rule).toBe('type');
      expect(ageError?.expected).toBe('number');
      expect(ageError?.actual).toContain('string');
      expect(ageError?.actual).toContain('not-a-number');
    }
  });

  it('returns valid:true for HTTP 204 with empty body', () => {
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 204, '');
    expect(result.valid).toBe(true);
  });

  it('returns invalid for HTTP 204 with a non-empty body', () => {
    const result = validateResponse(
      TEST_SPEC,
      '/services/apexrest/contacts',
      'POST',
      204,
      '{"something": "here"}'
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.contractFailure).toBe(true);
    }
  });

  it('returns invalid when status code is not documented', () => {
    const result = validateResponse(
      TEST_SPEC,
      '/services/apexrest/contacts',
      'POST',
      418, // not in spec
      '{}'
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.contractFailure).toBe(true);
      expect(result.errors[0]?.field).toBe('status');
    }
  });

  it('returns valid:true when spec has no content schema (any body is acceptable)', () => {
    const result = validateResponse(
      TEST_SPEC,
      '/services/apexrest/contacts',
      'GET',
      200,
      'anything'
    );
    expect(result.valid).toBe(true);
  });

  it('returns invalid with contractFailure:false when body is not valid JSON', () => {
    const result = validateResponse(
      TEST_SPEC,
      '/services/apexrest/contacts',
      'POST',
      200,
      'not-json'
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.contractFailure).toBe(false);
      expect(result.errors[0]?.message).toMatch(/not valid JSON/);
    }
  });

  it('returns invalid when body is empty but schema is required', () => {
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 200, '');
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.contractFailure).toBe(true);
      expect(result.errors[0]?.message).toMatch(/empty/);
    }
  });

  it('handles nullable fields via OpenAPI 3.0 nullable:true', () => {
    // value is null — should be valid because nullable: true
    const body = JSON.stringify({ id: 'item1', value: null });
    const result = validateResponse(
      TEST_SPEC,
      '/services/apexrest/items/{itemId}',
      'GET',
      200,
      body
    );
    expect(result.valid).toBe(true);
  });

  it('validates error response schemas for 4xx codes', () => {
    const body = JSON.stringify({ message: 'Bad input' });
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 400, body);
    expect(result.valid).toBe(true);
  });

  it('collects all errors when multiple fields fail', () => {
    // Both id and name are missing (required), and an extra field shouldn't matter
    const body = JSON.stringify({ extra: 'field' });
    const result = validateResponse(TEST_SPEC, '/services/apexrest/contacts', 'POST', 200, body);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.length).toBeGreaterThanOrEqual(2);
    }
  });
});
