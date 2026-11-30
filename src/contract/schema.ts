/**
 * contract/schema.ts
 *
 * The shape of a contract YAML file. Shared by every command that reads one.
 */

import { z } from 'zod';

const ContractValidationSchema = z.strictObject({
  expectedStatus: z
    .union([z.literal('2xx'), z.number().int(), z.array(z.number().int())])
    .optional(),
  allowExtraFields: z.boolean().optional(),
  checkRequestBody: z.boolean().optional(),
});

export const ContractSchema = z
  .object({
    spec: z.string().describe('Path to OpenAPI specification file'),
    endpoint: z.string().describe('Apex REST endpoint path (e.g. /services/apexrest/contacts)'),
    method: z.enum(['GET', 'PUT', 'POST', 'DELETE']).describe('HTTP method'),
    fixtures: z
      .record(
        z.string(),
        z.object({
          soql: z.string(),
          field: z.string(),
        })
      )
      .default({}),
    body: z.record(z.string(), z.unknown()).optional().describe('Optional JSON request body'),
    expectedStatus: z
      .union([z.literal('2xx'), z.number().int(), z.array(z.number().int())])
      .optional()
      .describe('Expected HTTP status code. Defaults to any 2xx. Use for negative tests.'),
    validation: ContractValidationSchema.optional(),
    thresholds: z
      .strictObject({
        responseTimeMs: z
          .strictObject({
            warn: z.number().int().positive().optional(),
            fail: z.number().int().positive().optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .superRefine((contract, ctx) => {
    if (
      contract.expectedStatus !== undefined &&
      contract.validation?.expectedStatus !== undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['validation', 'expectedStatus'],
        message: 'Set expectedStatus either at the top level or inside validation, not both.',
      });
    }
    const times = contract.thresholds?.responseTimeMs;
    if (times?.warn !== undefined && times.fail !== undefined && times.warn > times.fail) {
      ctx.addIssue({
        code: 'custom',
        path: ['thresholds', 'responseTimeMs', 'warn'],
        message: 'responseTimeMs.warn must be less than or equal to responseTimeMs.fail',
      });
    }
  });

export type Contract = z.infer<typeof ContractSchema>;
