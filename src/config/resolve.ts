import { resolve, dirname } from 'node:path';
import { loadYaml } from './yaml-loader.js';
import { z } from 'zod';
import { ConfigSchema, ConfigSchemaBase, type Config } from './schema.js';

export type ResolvedConfig = Omit<Config, 'profiles' | 'diff' | 'explain'> & {
  configPath?: string;
  activeProfile?: string;
  provenance: Record<string, string>;
};

export type RuntimeConfig = Pick<
  Config,
  | 'schemaVersion'
  | 'org'
  | 'contracts'
  | 'generate'
  | 'run'
  | 'validation'
  | 'thresholds'
  | 'fixtures'
  | 'safety'
  | 'output'
  | 'failOn'
  | 'metrics'
>;

interface Input {
  cwd: string;
  path?: string;
  flags: Record<string, unknown>;
  env: Record<string, unknown>;
  schema: typeof ConfigSchema;
  merge: <T>(base: T, override: unknown) => T;
  profile?: string;
}

export async function resolveConfigLayers(input: Input): Promise<ResolvedConfig> {
  let file: Record<string, unknown> = {};
  if (input.path) file = await loadYaml<Record<string, unknown>>(input.path);
  // Validate each declared profile before selecting it, but defer cross-field
  // checks until after profile merging (the target org may come from a profile).
  const parsed = parseConfig(
    ConfigSchemaBase,
    input.path,
    input.path ? file : { schemaVersion: 1 }
  );
  const profiles = file['profiles'] as Record<string, unknown> | undefined;
  const profileName =
    input.profile ??
    (typeof input.flags['profile'] === 'string' ? input.flags['profile'] : undefined);
  let selected: Record<string, unknown> = parsed;
  if (typeof profileName === 'string') {
    const profile = profiles?.[profileName];
    if (profile === undefined)
      throw new Error(
        `Unknown profile "${profileName}"${profiles ? `; available: ${Object.keys(profiles).join(', ')}` : ''}`
      );
    selected = input.merge(selected, profile);
  }
  selected = { ...selected };
  delete selected['profiles'];
  let final = input.merge(selected, input.env) as Record<string, unknown>;
  const flags: Record<string, unknown> = {};
  const mapping: Record<string, [string, string]> = {
    verbose: ['output', 'verbose'],
    format: ['output', 'format'],
    json: ['output', 'format'],
    ui: ['output', 'ui'],
    animation: ['output', 'animation'],
    color: ['output', 'color'],
    ascii: ['output', 'ascii'],
    inspect: ['output', 'inspect'],
    metrics: ['metrics', 'enabled'],
    soqlDetails: ['metrics', 'soqlDetails'],
    source: ['contracts', 'source'],
    spec: ['generate', 'spec'],
    out: ['generate', 'outDir'],
    overwrite: ['generate', 'overwrite'],
  };
  for (const [name, value] of Object.entries(input.flags)) {
    const destination = mapping[name];
    if (destination && value !== undefined && (name !== 'json' || value === true)) {
      const [section, key] = destination;
      const v =
        name === 'json'
          ? 'json'
          : name === 'verbose' || name === 'ascii' || name === 'inspect'
            ? true
            : value;
      flags[section] = { ...(flags[section] as object | undefined), [key]: v };
    }
  }
  final = input.merge(final, flags) as Record<string, unknown>;
  const validated = parseConfig(input.schema, input.path, final);
  const root = input.path ? dirname(input.path) : input.cwd;
  validated.contracts.root = resolve(root, validated.contracts.root);
  if (validated.output.reportFile !== undefined)
    validated.output.reportFile = resolve(root, validated.output.reportFile);
  if (validated.output.markdownReportFile !== undefined)
    validated.output.markdownReportFile = resolve(root, validated.output.markdownReportFile);
  const provenance: Record<string, string> = {};
  const mark = (value: unknown, prefix: string, base = ''): void => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value))
        mark(child, prefix, base ? `${base}.${key}` : key);
    } else provenance[base] = prefix;
  };
  const { profiles: droppedProfiles, diff, explain, ...configValues } = validated;
  void droppedProfiles;
  void diff;
  void explain;
  mark(configValues, 'default');
  const markLayer = (value: unknown, prefix: string, base = ''): void => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value))
        markLayer(child, prefix, base ? `${base}.${key}` : key);
    } else provenance[base] = prefix;
  };
  const fileWithoutProfiles = { ...file };
  delete fileWithoutProfiles['profiles'];
  markLayer(fileWithoutProfiles, 'file');
  if (typeof profileName === 'string') markLayer(profiles?.[profileName], `profile:${profileName}`);
  const envSources: Record<string, string> = {
    'org.loginUrl': 'SF_LOGIN_URL',
    'org.apiVersion': 'SF_API_VERSION',
    'output.format': 'API_LENS_FORMAT',
    'output.verbose': 'API_LENS_VERBOSE',
    'output.reportFile': 'API_LENS_REPORT_FILE',
    'output.markdownReportFile': 'API_LENS_MARKDOWN_REPORT_FILE',
    'org.auth': 'API_LENS_AUTH',
    'metrics.enabled': 'API_LENS_METRICS',
    'metrics.soqlDetails': 'API_LENS_SOQL_DETAILS',
    'metrics.sfCli.targetOrg': 'SF_TARGET_ORG',
    'contracts.source': 'API_LENS_CONTRACT_SOURCE',
  };
  for (const [leaf, variable] of Object.entries(envSources)) {
    if (leafValue(input.env, leaf) !== undefined) provenance[leaf] = `env:${variable}`;
  }
  const flagSources: Record<string, string> = {
    'output.verbose': '--verbose',
    'output.format': '--format',
    'output.ui': '--no-ui',
    'output.animation': '--no-animation',
    'output.color': '--no-color',
    'output.ascii': '--ascii',
    'output.inspect': '--inspect',
    'metrics.enabled': '--metrics',
    'metrics.soqlDetails': '--soql-details',
    'contracts.source': '--source',
  };
  for (const [leaf, flag] of Object.entries(flagSources)) {
    if (leafValue(flags, leaf) !== undefined)
      provenance[leaf] =
        leaf === 'metrics.enabled' || leaf === 'contracts.source'
          ? 'cli-flag'
          : `flag:${leaf === 'output.format' && input.flags['json'] === true ? '--json' : flag}`;
  }
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
  };
  freeze(configValues);
  return Object.freeze({
    ...configValues,
    ...(input.path ? { configPath: input.path } : {}),
    ...(typeof profileName === 'string' ? { activeProfile: profileName } : {}),
    provenance: Object.freeze(provenance),
  });
}

function parseConfig(schema: Input['schema'], path: string | undefined, value: unknown): Config {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new Error(`${path ?? 'config'}: ${z.prettifyError(error)}`, { cause: error });
    throw error;
  }
}

function leafValue(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}
