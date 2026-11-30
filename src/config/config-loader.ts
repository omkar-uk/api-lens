import { ConfigSchema } from './schema.js';
import { discoverConfig } from './discover.js';
import { environmentLayer } from './env.js';
import { deepMerge } from './merge.js';
import { resolveConfigLayers } from './resolve.js';

export { type ResolvedConfig } from './resolve.js';
export interface ResolveConfigInput {
  cwd: string;
  flags?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
}

export async function resolveConfig(input: ResolveConfigInput) {
  const env = input.env ?? {};
  const flags = input.flags ?? {};
  const found = await discoverConfig(input.cwd, input.flags?.['config'], env['API_LENS_CONFIG']);
  return resolveConfigLayers({
    cwd: input.cwd,
    ...(found !== undefined ? { path: found } : {}),
    flags,
    env: environmentLayer(env),
    schema: ConfigSchema,
    merge: deepMerge,
    ...(typeof flags['profile'] === 'string'
      ? { profile: flags['profile'] }
      : typeof env['API_LENS_PROFILE'] === 'string'
        ? { profile: env['API_LENS_PROFILE'] }
        : {}),
  });
}
