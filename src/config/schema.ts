// src/config/schema.ts
import { z } from 'zod';
import { deepMerge } from './merge.js';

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
export const ContractsSchema = z.strictObject({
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

// Reserved for later features. These keys remain accepted but ignored.
const Reserved = z.record(z.string(), z.unknown()).optional();

/**
 * Profile schema configuration.
 * A profile can override any configuration section, but only the keys it names.
 * This allows defining multiple org/contract/run profiles with different settings.
 */
export const ProfileSchema = z.strictObject({
  org: OrgSchema.partial().optional(),
  contracts: ContractsSchema.partial().optional(),
  run: RunSchema.partial().optional(),
  validation: ValidationSchema.partial().optional(),
  thresholds: ThresholdsBase.partial().optional(),
  fixtures: FixturesSchema.partial().optional(),
  safety: SafetySchema.partial().optional(),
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
  generate: Reserved,
  diff: Reserved,
  explain: Reserved,
});

// Ensures that when using sf-cli authentication or a target-org session,
    // the target organization ID is required both at the root config level
    // and within every profile's merged metrics configuration.
export const ConfigSchema = ConfigSchemaBase.superRefine((config, context) => {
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
