import { ConfigSchema } from './schema.js';
import { discoverConfig } from './discover.js';
import { environmentLayer } from './env.js';
import { deepMerge } from './merge.js';
import { resolveConfigLayers } from './resolve.js';

export { type ResolvedConfig, type RuntimeConfig } from './resolve.js';
/**
 * Input parameters for resolving configuration.
 *
 * - cwd: The current working directory to search for config files
 * - flags: Optional command-line flags that override config settings
 * - env: Optional environment variables
 */
export interface ResolveConfigInput {
  cwd: string;
  flags?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
}

/**
 * Resolves the full configuration by:
 * 1. Discovering config files in the given working directory
 * 2. Applying environment layering
 * 3. Merging config layers according to the schema
 * 4. Applying profile and flag overrides
 *
 * The resolution process follows this order:
 * - Default config discovery
 * - Environment variable layering
 * - Flag overrides (command-line)
 * - Profile-specific configuration
 *
 * @param input - The configuration resolution input
 * @returns A promise that resolves to the fully resolved configuration
 */
export async function resolveConfig(input: ResolveConfigInput) {
  const env = input.env ?? {};
  const cleanEnv = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== '')
  ) as NodeJS.ProcessEnv;
  // Remove empty environment values and ensure a clean env object
  const flags = input.flags ?? {};
  // Default flags to an empty object if none provided
  const found = await discoverConfig(
    input.cwd,
    input.flags?.['config'],
    cleanEnv['API_LENS_CONFIG']
  );
  // Discover config file in the working directory, respecting --config flag and API_LENS_CONFIG env var
  return resolveConfigLayers({
    cwd: input.cwd,
    ...(found !== undefined ? { path: found } : {}),
    // Include config file path if discovered, otherwise omit
    flags,
    env: environmentLayer(cleanEnv),
    // Apply environment layering (base env + overrides)
    schema: ConfigSchema,
    // Use the configured merge strategy (deepMerge)
    merge: deepMerge,
    ...(typeof flags['profile'] === 'string'
      ? { profile: flags['profile'] }
      : typeof cleanEnv['API_LENS_PROFILE'] === 'string'
        ? { profile: cleanEnv['API_LENS_PROFILE'] }
        : {}),
    // Use profile from flags, then env var, then no profile
  });
}
