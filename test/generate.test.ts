import { describe, expect, it } from 'vitest';
import type { OpenAPI } from 'openapi-types';
import { ConfigSchema, type GenerateConfig } from '../src/config/schema.js';
import { ContractSchema } from '../src/contract/schema.js';
import { buildContractsFromSpec, GenerateError } from '../src/contract/generate.js';

const safety = { allowWriteMethods: true };

function options(overrides: Record<string, unknown> = {}): GenerateConfig {
    return ConfigSchema.parse({
        schemaVersion: 1,
        safety,
        generate: {
            spec: 's.yaml',
            fixtureDefaults: { contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
            ...overrides,
        },
    }).generate;
}

const spec = {
    paths: {
        '/services/apexrest/contacts/{contactId}': {
            get: { operationId: 'getContact', responses: { '400': {}, '201': {}, '200': {} } },
            put: {
                operationId: 'updateContact',
                responses: { '200': {} },
                requestBody: {
                    content: {
                        'application/json': {
                            examples: {
                                valid: { value: { id: 'x', email: 'a@b.com' } },
                                invalid: { value: { id: 'x', email: 'nope' } },
                            },
                        },
                    },
                },
            },
        },
        '/services/apexrest/contacts': {
            post: {
                operationId: 'submitContact',
                responses: { '200': {}, '201': {} },
                requestBody: {
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['email', 'count', 'at', 'ref', 'kind', 'flag'],
                                properties: {
                                    email: { type: 'string', format: 'email' },
                                    count: { type: 'integer' },
                                    at: { type: 'string', format: 'date-time' },
                                    ref: { type: 'string', format: 'uuid' },
                                    kind: { type: 'string', enum: ['a', 'b'] },
                                    flag: { type: 'boolean', default: true },
                                    optional: { type: 'string' },
                                },
                            },
                        },
                    },
                },
            },
        },
        '/services/apexrest/orders/{orderId}': { get: { responses: { '200': {} } } },
        '/other/path': { get: { responses: { '200': {} } } },
    },
} as unknown as OpenAPI.Document;

describe('buildContractsFromSpec', () => {
    it('builds a GET contract with a fixture and the lowest 2xx status', () => {
        const { contracts } = buildContractsFromSpec(spec, 's.yaml', options(), safety);
        const contact = contracts.find((c) => c.id === 'generated:getContact');
        expect(contact?.contract.endpoint).toBe('/services/apexrest/contacts/{contactId}');
        expect(contact?.contract.expectedStatus).toBe(200);
        expect(Object.keys(contact?.contract.fixtures ?? {})).toEqual(['contactId']);
        expect(contact?.origin.kind).toBe('generate');
    });

    it('skips operations with a missing fixture default and reports them', () => {
        const { contracts, untested } = buildContractsFromSpec(spec, 's.yaml', options(), safety);
        expect(contracts.map((c) => c.id)).toEqual(['generated:getContact']);
        expect(untested).toEqual([
            {
                operation: 'GET /services/apexrest/orders/{orderId}',
                reason: expect.stringContaining('orderId'),
            },
        ]);
    });

    it('throws one error listing every problem with onMissing: error', () => {
        expect(() =>
            buildContractsFromSpec(spec, 's.yaml', options({ onMissing: 'error' }), safety)
        ).toThrow(GenerateError);
    });

    it('creates one case per request body example', () => {
        const { contracts } = buildContractsFromSpec(
            spec,
            's.yaml',
            options({ methods: ['PUT'], bodyBindings: { id: 'contactId' } }),
            safety
        );
        expect(contracts.map((c) => [c.id, c.caseName])).toEqual([
            ['generated:updateContact > valid', 'valid'],
            ['generated:updateContact > invalid', 'invalid'],
        ]);
        expect(contracts[0]?.contract.body).toEqual({ id: '{contactId}', email: 'a@b.com' });
        expect(Object.keys(contracts[0]?.contract.fixtures ?? {})).toEqual(['contactId']);
    });

    it('builds a minimal body from required schema properties', () => {
        const { contracts } = buildContractsFromSpec(
            spec,
            's.yaml',
            options({ methods: ['POST'], bodyFrom: 'schema' }),
            safety
        );
        expect(contracts[0]?.contract.body).toEqual({
            email: 'user@example.com',
            count: 0,
            at: '2025-01-01T00:00:00Z',
            ref: '00000000-0000-4000-8000-000000000000',
            kind: 'a',
            flag: true,
        });
        expect(contracts[0]?.contract.expectedStatus).toBe(200);
    });

    it('follows onMissing when no example exists', () => {
        const { contracts, untested } = buildContractsFromSpec(
            spec,
            's.yaml',
            options({ methods: ['POST'], bodyFrom: 'example' }),
            safety
        );
        expect(contracts).toEqual([]);
        expect(untested[0]?.reason).toMatch(/example/);
    });

    it('sends no body with bodyFrom: none', () => {
        const { contracts } = buildContractsFromSpec(
            spec,
            's.yaml',
            options({ methods: ['POST'], bodyFrom: 'none' }),
            safety
        );
        expect(contracts[0]?.contract.body).toBeUndefined();
    });

    it('refuses write methods without safety.allowWriteMethods', () => {
        expect(() =>
            buildContractsFromSpec(spec, 's.yaml', options({ methods: ['PUT'] }), {
                allowWriteMethods: false,
            })
        ).toThrow(/allowWriteMethods/);
    });

    it('applies include and exclude globs', () => {
        const only = buildContractsFromSpec(
            spec,
            's.yaml',
            options({ include: ['/other/**'], fixtureDefaults: {} }),
            safety
        );
        expect(only.contracts.map((c) => c.contract.endpoint)).toEqual(['/other/path']);
        const none = buildContractsFromSpec(
            spec,
            's.yaml',
            options({ include: ['/**'], exclude: ['/other/**', '**/{contactId}', '**/{orderId}'] }),
            safety
        );
        expect(none.contracts).toEqual([]);
    });

    it('is deterministic and every contract re-validates against the schema', () => {
        const config = options({ methods: ['GET', 'POST', 'PUT'], bodyFrom: 'schema' });
        const first = buildContractsFromSpec(spec, 's.yaml', config, safety);
        const second = buildContractsFromSpec(spec, 's.yaml', config, safety);
        expect(first).toEqual(second);
        for (const resolved of first.contracts)
            expect(() => ContractSchema.parse(resolved.contract)).not.toThrow();
    });
});