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

// --- Cases ---

/**
 * A test case that can override or patch the contract-level body,
 * and provide case-level expectedStatus, validation, thresholds, fixtures, tags, and skip.
 */
const CaseSchema = z
  .strictObject({
    name: z.string().describe('Case name, unique within the contract (case-insensitive)'),
    description: z.string().optional().describe('Optional case description'),
    body: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Replaces the contract-level body for this case (mutually exclusive with patch)'),
    patch: z
      .strictObject({
        set: z.record(z.string(), z.unknown()).optional(),
        remove: z.array(z.string()).optional(),
      })
      .optional()
      .describe('Patches the contract-level body (mutually exclusive with body)'),
    fixtures: z
      .record(
        z.string(),
        z.strictObject({
          soql: z.string(),
          field: z.string(),
        })
      )
      .optional()
      .describe('Merged over contract fixtures by name'),
    expectedStatus: z
      .union([z.literal('2xx'), z.number().int(), z.array(z.number().int())])
      .optional()
      .describe('Expected HTTP status code for this case'),
    validation: ContractValidationSchema.optional().describe(
      'Same shape as the contract-level override'
    ),
    thresholds: z
      .strictObject({
        responseTimeMs: z
          .strictObject({
            warn: z.number().int().positive().optional(),
            fail: z.number().int().positive().optional(),
          })
          .optional(),
      })
      .optional()
      .describe('Same shape as the contract-level override'),
    tags: z.array(z.string()).optional().describe('Tags for this case'),
    skip: z
      .union([z.literal(true), z.string()])
      .optional()
      .describe('Boolean or a reason string; when true the case is skipped'),
  })
  .refine(
    (data) => {
      // body and patch are mutually exclusive: they cannot both be present
      const hasBody = data.body !== undefined;
      const hasPatch = data.patch !== undefined;
      return !(hasBody && hasPatch);
    },
    {
      message: 'body and patch are mutually exclusive',
      path: ['patch'],
    }
  );

// --- Table ---

/**
 * Table-driven cases: rows of data (inline or loaded from a CSV file) that fill
 * placeholders in the contract body via `${column}` syntax.
 */
const TableSchema = z
  .strictObject({
    columns: z
      .array(z.string())
      .optional()
      .describe(
        'Column names; optional when file is set (must match CSV header if provided). Special: name, expectedStatus, tags'
      ),
    rows: z
      .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
      .optional()
      .describe('Rows of data; each row must have exactly columns.length cells'),
    file: z.string().min(1).optional().describe('Optional CSV path relative to the contract file'),
  })
  .superRefine((data, ctx) => {
    const hasRows = (data.rows?.length ?? 0) > 0;
    const hasFile = data.file !== undefined;
    if (!hasRows && !hasFile) {
      ctx.addIssue({
        code: 'custom',
        path: ['rows'],
        message: 'table needs rows or file',
      });
    }
    if (hasRows && hasFile) {
      ctx.addIssue({
        code: 'custom',
        path: ['file'],
        message: 'table cannot specify both rows and file',
      });
    }
    if (!hasFile && data.columns === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['columns'],
        message: 'table requires columns when file is not provided',
      });
    }
  });

// --- Main contract ---

export const ContractSchema = z
  .object({
    spec: z.string().describe('Path to OpenAPI specification file'),
    endpoint: z.string().describe('Apex REST endpoint path (e.g. /services/apexrest/contacts)'),
    method: z.enum(['GET', 'PUT', 'POST', 'DELETE']).describe('HTTP method'),
    fixtures: z
      .record(
        z.string(),
        z.strictObject({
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
    cases: z.array(CaseSchema).optional().describe('Explicit test cases'),
    table: TableSchema.optional().describe('Table-driven cases'),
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
    // Check for duplicate case names (case-insensitive)
    if (contract.cases) {
      const names = contract.cases.map((c) => c.name.toLowerCase());
      const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
      if (duplicates.length > 0) {
        const dupName = duplicates[0];
        ctx.addIssue({
          code: 'custom',
          path: ['cases'],
          message: `Duplicate case name: "${dupName}" (case-insensitive)`,
        });
      }
    }
  });

export type Contract = z.infer<typeof ContractSchema>;
