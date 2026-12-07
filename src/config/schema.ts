// src/config/schema.ts
import { z } from 'zod';
import { deepMerge } from './merge.js';
import { checkFixtureSoql, checkSafeSelect, checkSoqlFragment } from './soql.js';

/**
 * Organization/Salesforce connection configuration.
 * Defines how to connect to the Salesforce organization including the login URL,
 * API version, timeout settings, and whether production environment is allowed.
 */
export const OrgSchema = z.strictObject({
  loginUrl: z.url().default('https://test.salesforce.com'),
  auth: z.enum(['jwt', 'sf-cli']).default('jwt'),
  apiVersion: z
    .string()
    .regex(/^\d+\.\d+$/)
    .default('61.0'),
  timeoutMs: z.number().int().positive().default(30000),
  allowProduction: z.boolean().default(false),
});

/**
 * Contract file discovery configuration.
 * Specifies where to find contract files, which patterns to include, and which to exclude.
 */
export const CONTRACT_SOURCES = ['files', 'generate', 'salesforce'] as const;
const ContractSourceSchema = z.enum(CONTRACT_SOURCES);

/**
 * Where contracts come from: one source or a non-empty list of unique sources.
 * Always normalised to an array in the parsed config.
 */
const ContractSourceListSchema = z
  .union(
    [
      ContractSourceSchema,
      z
        .array(ContractSourceSchema)
        .min(1)
        .refine((list) => new Set(list).size === list.length, {
          message: 'contracts.source must not list the same source twice',
        }),
    ],
    {
      error: () =>
        `contracts.source must be one of ${CONTRACT_SOURCES.join(', ')}, or a non-empty list of unique sources`,
    }
  )
  .transform((value): (typeof CONTRACT_SOURCES)[number][] =>
    Array.isArray(value) ? value : [value]
  );

export const ContractsSchema = z.strictObject({
  source: ContractSourceListSchema.prefault('files'),
  root: z.string().default('.'),
  include: z.array(z.string()).default(['**/*.contract.yaml']),
  exclude: z.array(z.string()).default([]),
});

/**
 * Execution control configuration.
 * Controls fail-fast behavior, concurrency level, retry attempts, and repeat count.
 */
export const RunSchema = z.strictObject({
  failFast: z.boolean().default(false),
  concurrency: z.number().int().min(1).default(1),
  retries: z.number().int().min(0).max(5).default(0),
  repeat: z.number().int().min(1).default(1),
});

/**
 * Response validation rules configuration.
 * Defines expected status codes, allowed extra fields, request body checking,
 * circular reference handling, and whether warnings should be treated as errors.
 */
export const ValidationSchema = z.strictObject({
  expectedStatus: z
    .union([z.literal('2xx'), z.number().int(), z.array(z.number().int())])
    .default('2xx'),
  allowExtraFields: z.boolean().default(false),
  checkRequestBody: z.boolean().default(true),
  circularRefs: z.enum(['warn', 'error']).default('warn'),
  warningsAsErrors: z.boolean().default(false),
  failOnUntested: z.boolean().default(false),
});

/**
 * Performance thresholds configuration.
 * Sets response time thresholds in milliseconds. A warning is triggered when
 * response time exceeds the `warn` value, and a failure when it exceeds the `fail` value.
 * warn must be less than or equal to fail if both are specified.
 */
export const ThresholdsBase = z.strictObject({
  responseTimeMs: z
    .strictObject({
      warn: z.number().int().positive().optional(),
      fail: z.number().int().positive().optional(),
    })
    .prefault({}),
});
export const ThresholdsSchema = ThresholdsBase.refine(
  (t) =>
    t.responseTimeMs.warn === undefined ||
    t.responseTimeMs.fail === undefined ||
    t.responseTimeMs.warn <= t.responseTimeMs.fail,
  { message: 'responseTimeMs.warn must be less than or equal to responseTimeMs.fail' }
);

/**
 * Fixture management configuration.
 * Controls how fixtures are handled when empty (error or skip), whether a limit is required,
 * and whether identical fixture SOQL queries are cached within a single run.
 */
export const FixturesSchema = z.strictObject({
  onEmpty: z.enum(['error', 'skip']).default('error'),
  requireLimit: z.boolean().default(true),
  cache: z.boolean().default(true),
});

/**
 * Safety configuration.
 * Controls whether write methods are allowed and which fields should be redacted
 * from logs or outputs for security/privacy.
 */
export const SafetySchema = z.strictObject({
  allowWriteMethods: z.boolean().default(false),
  redact: z.array(z.string()).default([]),
});

/**
 * Output formatting configuration.
 * Controls the display format (auto/table/json/junit/markdown), color output,
 * ASCII mode, animation settings, UI visibility, inspection mode, verbosity,
 * and optional report file path.
 */
export const OutputSchema = z.strictObject({
  format: z.enum(['auto', 'table', 'json', 'junit', 'markdown']).default('auto'),
  color: z.boolean().default(true),
  ascii: z.boolean().default(false),
  animation: z.boolean().default(true),
  ui: z.boolean().default(true),
  inspect: z.boolean().default(false),
  verbose: z.boolean().default(false),
  /** Explicit report destination; when omitted Markdown reports get a unique timestamped name. */
  reportFile: z.string().optional(),
  /** Optional Markdown export destination; takes precedence over the generated unique filename. */
  markdownReportFile: z.string().optional(),
});

/**
 * Determines which validation failures should cause the process to fail.
 * Can include 'schema', 'status', 'threshold', and/or 'warnings'.
 */
export const FailOnSchema = z
  .array(z.enum(['schema', 'status', 'threshold', 'warnings']))
  .default(['schema', 'status', 'threshold']);

const MetricThresholdSchema = z.strictObject({
  warn: z.number().int().positive().optional(),
  fail: z.number().int().positive().optional(),
});

const MetricsThresholdsBase = z.strictObject({
  cpuTimeMs: MetricThresholdSchema.prefault({}),
  soqlQueries: MetricThresholdSchema.prefault({}),
  heapBytes: MetricThresholdSchema.prefault({}),
});

function thresholdsAreOrdered(value: z.infer<typeof MetricsThresholdsBase>): boolean {
  return Object.values(value).every(
    (limits) => limits.warn === undefined || limits.fail === undefined || limits.warn <= limits.fail
  );
}

const MetricsThresholdsSchema = MetricsThresholdsBase.refine(thresholdsAreOrdered, {
  message: 'Metric threshold warn values must be less than or equal to fail values',
});

const SfCliSchema = z.strictObject({
  command: z.string().min(1).default('sf'),
  session: z.enum(['bridge', 'target-org']).default('bridge'),
  targetOrg: z.string().min(1).nullable().default(null),
  allowUserMismatch: z.boolean().default(false),
});

export const MetricsSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    soqlDetails: z.boolean().default(false),
    source: z.enum(['sf-cli']).default('sf-cli'),
    required: z.boolean().default(false),
    warnAtPercent: z.number().int().min(1).max(100).default(80),
    waitMs: z.number().int().positive().default(15000),
    deleteLogs: z.boolean().default(false),
    sfCli: SfCliSchema.prefault({}),
    thresholds: MetricsThresholdsSchema.prefault({}),
  })
  .refine((metrics) => thresholdsAreOrdered(metrics.thresholds), {
    message: 'Metric threshold warn values must be less than or equal to fail values',
    path: ['thresholds'],
  });

// Profiles accept partial overrides. Ordering is checked on the resolved config
// after the selected profile has been merged with file and default values.
const MetricsProfileSchema = z.strictObject({
  enabled: z.boolean().optional(),
  soqlDetails: z.boolean().optional(),
  source: z.enum(['sf-cli']).optional(),
  required: z.boolean().optional(),
  warnAtPercent: z.number().int().min(1).max(100).optional(),
  waitMs: z.number().int().positive().optional(),
  deleteLogs: z.boolean().optional(),
  sfCli: SfCliSchema.partial().optional(),
  thresholds: MetricsThresholdsBase.partial().optional(),
});

const WRITE_METHODS = ['POST', 'PUT', 'DELETE'] as const;

const FixtureDefaultSchema = z.strictObject({
  soql: z.string().trim().min(1),
  field: z.string().trim().min(1),
});

/**
 * Contract generation from OpenAPI specifications (`contracts.source: generate`).
 */
const GenerateFields = {
  specs: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  outDir: z.string().min(1),
  overwrite: z.boolean(),
  methods: z.array(z.enum(['GET', 'POST', 'PUT', 'DELETE'])).min(1),
  include: z.array(z.string().min(1)),
  exclude: z.array(z.string().min(1)),
  fixtureDefaults: z.record(z.string(), FixtureDefaultSchema),
  bodyFrom: z.enum(['example', 'schema', 'none']),
  bodyBindings: z.record(z.string(), z.string().min(1)),
  onMissing: z.enum(['skip', 'error']),
};

export const GenerateSchema = z.strictObject({
  specs: GenerateFields.specs.optional(),
  outDir: GenerateFields.outDir.default('contracts/generated'),
  overwrite: GenerateFields.overwrite.default(false),
  methods: GenerateFields.methods.default(['GET']),
  include: GenerateFields.include.default(['/services/apexrest/**']),
  exclude: GenerateFields.exclude.default([]),
  fixtureDefaults: GenerateFields.fixtureDefaults.default({}),
  bodyFrom: GenerateFields.bodyFrom.default('example'),
  bodyBindings: GenerateFields.bodyBindings.default({}),
  onMissing: GenerateFields.onMissing.default('skip'),
});

// Profiles name only the keys they override; defaults must not be injected.
const GenerateProfileSchema = z.strictObject({
  specs: GenerateFields.specs.optional(),
  outDir: GenerateFields.outDir.optional(),
  overwrite: GenerateFields.overwrite.optional(),
  methods: GenerateFields.methods.optional(),
  include: GenerateFields.include.optional(),
  exclude: GenerateFields.exclude.optional(),
  fixtureDefaults: GenerateFields.fixtureDefaults.optional(),
  bodyFrom: GenerateFields.bodyFrom.optional(),
  bodyBindings: GenerateFields.bodyBindings.optional(),
  onMissing: GenerateFields.onMissing.optional(),
});

const SafetyProfileSchema = z.strictObject({
  allowWriteMethods: z.boolean().optional(),
  redact: z.array(z.string()).optional(),
});

const FixturesProfileSchema = z.strictObject({
  onEmpty: z.enum(['error', 'skip']).optional(),
  requireLimit: z.boolean().optional(),
  cache: z.boolean().optional(),
});

const ContractsProfileSchema = z.strictObject({
  source: ContractSourceListSchema.optional(),
  root: z.string().optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});

export type GenerateConfig = z.infer<typeof GenerateSchema>;

/** A column API name or a relationship path such as `Owner.Email`. */
export const COLUMN_PATH_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;
export const CUSTOM_METADATA_OBJECT_RE = /^[A-Za-z][A-Za-z0-9_]*__mdt$/;
export const CUSTOM_SETTING_OBJECT_RE = /^[A-Za-z][A-Za-z0-9_]*__c$/;

const ColumnSchema = z
  .string()
  .regex(COLUMN_PATH_RE, 'must be a field API name or a Relationship.Field path');

/** Contract property -> Salesforce column. */
const TEST_CASE_FIELD_DEFAULTS = {
  id: 'DeveloperName',
  active: 'Active__c',
  spec: 'Spec__c',
  endpoint: 'Endpoint__c',
  method: 'Method__c',
  expectedStatus: 'ExpectedStatus__c',
  body: 'Body__c',
  fixtures: 'Fixtures__c',
  tags: 'Tags__c',
  responseTimeWarnMs: 'ResponseWarnMs__c',
} as const;

const TestCaseFieldsSchema = z.strictObject({
  id: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.id),
  /** `null` means the table has no active flag: every row counts. */
  active: ColumnSchema.nullable().default(TEST_CASE_FIELD_DEFAULTS.active),
  spec: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.spec),
  endpoint: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.endpoint),
  method: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.method),
  expectedStatus: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.expectedStatus),
  body: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.body),
  fixtures: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.fixtures),
  tags: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.tags),
  responseTimeWarnMs: ColumnSchema.default(TEST_CASE_FIELD_DEFAULTS.responseTimeWarnMs),
});

/**
 * Where Salesforce-hosted test cases are read from (`contracts.source: salesforce`).
 */
export const TestCasesSchema = z.strictObject({
  provider: z.enum(['custom-metadata', 'custom-setting', 'soql']).default('custom-metadata'),
  object: z.string().min(1).default('ApiLens_TestCase__mdt'),
  query: z.string().min(1).nullable().default(null),
  where: z.string().min(1).nullable().default('Active__c = true'),
  orderBy: z.string().min(1).nullable().default('DeveloperName'),
  limit: z.number().int().min(1).max(5000).default(500),
  fields: TestCaseFieldsSchema.prefault({}),
  onInvalidRow: z.enum(['error', 'warn', 'skip']).default('error'),
  onEmpty: z.enum(['error', 'warn']).default('error'),
  saveTo: z.string().min(1).nullable().default(null),
});

export type TestCasesConfig = z.infer<typeof TestCasesSchema>;

// Profiles name only the keys they override; defaults must not be injected.
const TestCasesProfileSchema = z.strictObject({
  provider: z.enum(['custom-metadata', 'custom-setting', 'soql']).optional(),
  object: z.string().min(1).optional(),
  query: z.string().min(1).nullable().optional(),
  where: z.string().min(1).nullable().optional(),
  orderBy: z.string().min(1).nullable().optional(),
  limit: z.number().int().min(1).max(5000).optional(),
  fields: z
    .strictObject({
      id: ColumnSchema.optional(),
      active: ColumnSchema.nullable().optional(),
      spec: ColumnSchema.optional(),
      endpoint: ColumnSchema.optional(),
      method: ColumnSchema.optional(),
      expectedStatus: ColumnSchema.optional(),
      body: ColumnSchema.optional(),
      fixtures: ColumnSchema.optional(),
      tags: ColumnSchema.optional(),
      responseTimeWarnMs: ColumnSchema.optional(),
    })
    .optional(),
  onInvalidRow: z.enum(['error', 'warn', 'skip']).optional(),
  onEmpty: z.enum(['error', 'warn']).optional(),
  saveTo: z.string().min(1).nullable().optional(),
});

// Reserved for later features. These keys remain accepted but ignored.
const Reserved = z.record(z.string(), z.unknown()).optional();

/**
 * Profile schema configuration.
 * A profile can override any configuration section, but only the keys it names.
 * This allows defining multiple org/contract/run profiles with different settings.
 */
export const ProfileSchema = z.strictObject({
  org: OrgSchema.partial().optional(),
  contracts: ContractsProfileSchema.optional(),
  generate: GenerateProfileSchema.optional(),
  testCases: TestCasesProfileSchema.optional(),
  run: RunSchema.partial().optional(),
  validation: ValidationSchema.partial().optional(),
  thresholds: ThresholdsBase.partial().optional(),
  fixtures: FixturesProfileSchema.optional(),
  safety: SafetyProfileSchema.optional(),
  output: OutputSchema.partial().optional(),
  metrics: MetricsProfileSchema.optional(),
  failOn: FailOnSchema.optional(),
});

/**
 * Main configuration schema.
 * Defines all configuration options for the API lens tool including org connection,
 * contract discovery, execution settings, validation rules, performance thresholds,
 * fixture management, safety settings, output formatting, and failure conditions.
 * Profiles can override specific sections for different environments.
 */
export const ConfigSchemaBase = z.strictObject({
  schemaVersion: z.literal(1),

  org: OrgSchema.prefault({}),
  contracts: ContractsSchema.prefault({}),
  run: RunSchema.prefault({}),
  validation: ValidationSchema.prefault({}),
  thresholds: ThresholdsSchema.prefault({}),
  fixtures: FixturesSchema.prefault({}),
  safety: SafetySchema.prefault({}),
  output: OutputSchema.prefault({}),
  failOn: FailOnSchema,

  profiles: z.record(z.string(), ProfileSchema).default({}),

  metrics: MetricsSchema.prefault({}),
  generate: GenerateSchema.prefault({}),
  testCases: TestCasesSchema.prefault({}),
  diff: Reserved,
  explain: Reserved,
});

// Ensures that when using sf-cli authentication or a target-org session,
// the target organization ID is required both at the root config level
// and within every profile's merged metrics configuration.
interface GenerateCheckInput {
  contracts: { source: readonly string[] };
  generate: GenerateConfig;
  safety: { allowWriteMethods: boolean };
  fixtures: { requireLimit: boolean };
}

/** Cross-field checks for `generate`, run on the root config and on every merged profile. */
function checkGenerate(
  input: GenerateCheckInput,
  base: (string | number)[],
  context: z.RefinementCtx
): void {
  const { generate } = input;
  if (input.contracts.source.includes('generate') && generate.specs === undefined)
    context.addIssue({
      code: 'custom',
      path: [...base, 'generate', 'specs'],
      message: 'generate.specs is required when contracts.source includes "generate"',
    });
  const writes = generate.methods.filter((method) =>
    (WRITE_METHODS as readonly string[]).includes(method)
  );
  if (writes.length > 0 && !input.safety.allowWriteMethods)
    context.addIssue({
      code: 'custom',
      path: [...base, 'generate', 'methods'],
      message: `generate.methods includes ${writes.join(', ')}, which requires safety.allowWriteMethods: true`,
    });
  for (const [name, fixture] of Object.entries(generate.fixtureDefaults)) {
    const problem = checkFixtureSoql(fixture.soql, input.fixtures.requireLimit);
    if (problem)
      context.addIssue({
        code: 'custom',
        path: [...base, 'generate', 'fixtureDefaults', name, 'soql'],
        message: `generate.fixtureDefaults.${name}.soql ${problem}`,
      });
  }
}

interface TestCasesCheckInput {
  testCases: TestCasesConfig;
}

/**
 * Cross-field checks for `testCases`, run on the root config and on every merged
 * profile. They apply whatever `contracts.source` is, so a broken section is
 * caught before anyone selects `salesforce`.
 */
function checkTestCases(
  input: TestCasesCheckInput,
  base: (string | number)[],
  context: z.RefinementCtx
): void {
  const { testCases } = input;
  const at = (...path: string[]): (string | number)[] => [...base, 'testCases', ...path];

  if (testCases.provider === 'soql') {
    if (testCases.query === null)
      context.addIssue({
        code: 'custom',
        path: at('query'),
        message: 'testCases.query is required when testCases.provider is "soql"',
      });
    else {
      const problem = checkSafeSelect(testCases.query, { requireLimit: false });
      if (problem)
        context.addIssue({
          code: 'custom',
          path: at('query'),
          message: `testCases.query ${problem}`,
        });
    }
  } else {
    if (testCases.query !== null)
      context.addIssue({
        code: 'custom',
        path: at('query'),
        message: 'testCases.query is only used when testCases.provider is "soql"',
      });
    const pattern =
      testCases.provider === 'custom-metadata'
        ? CUSTOM_METADATA_OBJECT_RE
        : CUSTOM_SETTING_OBJECT_RE;
    if (!pattern.test(testCases.object))
      context.addIssue({
        code: 'custom',
        path: at('object'),
        message:
          testCases.provider === 'custom-metadata'
            ? `testCases.object "${testCases.object}" must be a custom metadata type API name ending in __mdt`
            : `testCases.object "${testCases.object}" must be a custom setting API name ending in __c`,
      });
  }

  // `where` and `orderBy` are SOQL fragments: they must not smuggle in a second statement.
  for (const key of ['where', 'orderBy'] as const) {
    const value = testCases[key];
    const problem = value === null ? undefined : checkSoqlFragment(value);
    if (problem)
      context.addIssue({
        code: 'custom',
        path: at(key),
        message: `testCases.${key} ${problem}`,
      });
  }
}

export const ConfigSchema = ConfigSchemaBase.superRefine((config, context) => {
  checkGenerate(config, [], context);
  checkTestCases(config, [], context);

  // Root-level check: if the org uses sf-cli auth or the metrics session
  // is target-org, then targetOrg must be provided at the top level.
  if (
    (config.org.auth === 'sf-cli' || config.metrics.sfCli.session === 'target-org') &&
    config.metrics.sfCli.targetOrg === null
  ) {
    context.addIssue({
      code: 'custom',
      path: ['metrics', 'sfCli', 'targetOrg'],
      message:
        'metrics.sfCli.targetOrg is required when org.auth is sf-cli or session is target-org',
    });
  }

  // Iterate over every defined profile to validate its merged metrics config.
  for (const [name, profile] of Object.entries(config.profiles)) {
    const profileEffective = deepMerge(
      {
        contracts: config.contracts,
        generate: config.generate,
        safety: config.safety,
        fixtures: config.fixtures,
        testCases: config.testCases,
      },
      {
        contracts: profile.contracts ?? {},
        generate: profile.generate ?? {},
        safety: profile.safety ?? {},
        fixtures: profile.fixtures ?? {},
        testCases: profile.testCases ?? {},
      }
    );
    const profileSources = ContractSourceListSchema.safeParse(profileEffective.contracts.source);
    if (profileSources.success)
      checkGenerate(
        {
          ...profileEffective,
          contracts: { source: profileSources.data },
        },
        ['profiles', name],
        context
      );
    if (profileSources.success)
      checkTestCases({ testCases: profileEffective.testCases }, ['profiles', name], context);

    // Deep-merge the base org/metrics with the profile's overrides so we
    // validate the effective (resolved) configuration for this profile.
    const effective = deepMerge(
      { org: config.org, metrics: config.metrics },
      { org: profile.org ?? {}, metrics: profile.metrics ?? {} }
    );

    // Parse the merged metrics with Zod's MetricsSchema (which already validates
    // threshold ordering: warn <= fail). If invalid, add an issue and skip this profile.
    const metrics = MetricsSchema.safeParse(effective.metrics);
    if (!metrics.success) {
      context.addIssue({
        code: 'custom',
        path: ['profiles', name, 'metrics', 'thresholds'],
        message: 'Metric threshold warn values must be less than or equal to fail values',
      });
      continue;
    }

    // Per-profile check: after merging, if the effective org auth is sf-cli
    // or the session is target-org, then targetOrg must be provided in this profile's metrics.
    if (
      (effective.org.auth === 'sf-cli' || metrics.data.sfCli.session === 'target-org') &&
      metrics.data.sfCli.targetOrg === null
    ) {
      context.addIssue({
        code: 'custom',
        path: ['profiles', name, 'metrics', 'sfCli', 'targetOrg'],
        message:
          'metrics.sfCli.targetOrg is required when org.auth is sf-cli or session is target-org',
      });
    }
  }
});

export type Config = z.infer<typeof ConfigSchema>;
