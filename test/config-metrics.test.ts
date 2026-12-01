import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config/config-loader.js';
import { ConfigSchema } from '../src/config/schema.js';
import { z } from 'zod';

describe('metrics configuration', () => {
  it('applies strict defaults and rejects unknown metrics keys', () => {
    const config = ConfigSchema.parse({ schemaVersion: 1 });
    expect(config.org.auth).toBe('jwt');
    expect(config.metrics).toEqual({
      enabled: false,
      soqlDetails: false,
      source: 'sf-cli',
      required: false,
      warnAtPercent: 80,
      waitMs: 15000,
      deleteLogs: false,
      sfCli: {
        command: 'sf',
        session: 'bridge',
        targetOrg: null,
        allowUserMismatch: false,
      },
      thresholds: { cpuTimeMs: {}, soqlQueries: {}, heapBytes: {} },
    });
    expect(() =>
      ConfigSchema.parse({ schemaVersion: 1, metrics: { enabled: false, unknown: true } })
    ).toThrow(z.ZodError);
  });

  it('checks merged profile thresholds and cross-field requirements', async () => {
    expect(() =>
      ConfigSchema.parse({
        schemaVersion: 1,
        profiles: {
          bad: { metrics: { thresholds: { cpuTimeMs: { warn: 20, fail: 10 } } } },
        },
      })
    ).toThrow(/Metric threshold warn values must be less than or equal to fail values/);
    expect(() =>
      ConfigSchema.parse({
        schemaVersion: 1,
        profiles: { bad: { org: { auth: 'sf-cli' } } },
      })
    ).toThrow(/targetOrg is required/);

    await expect(
      resolveWithFile(
        `schemaVersion: 1\nprofiles:\n  bad:\n    metrics:\n      thresholds:\n        cpuTimeMs: { warn: 20, fail: 10 }\n`,
        'bad'
      )
    ).rejects.toThrow(/warn values must be less than or equal to fail values/);
    await expect(
      resolveWithFile(
        `schemaVersion: 1\nmetrics:\n  thresholds:\n    cpuTimeMs: { fail: 10 }\nprofiles:\n  bad:\n    metrics:\n      thresholds:\n        cpuTimeMs: { warn: 20 }\n`,
        'bad'
      )
    ).rejects.toThrow(/warn values must be less than or equal to fail values/);

    await expect(resolveWithFile('schemaVersion: 1\norg:\n  auth: sf-cli\n')).rejects.toThrow(
      /targetOrg is required/
    );

    const selectedProfile = await resolveWithFile(
      `schemaVersion: 1\nprofiles:\n  cli:\n    org: { auth: sf-cli }\n    metrics:\n      sfCli: { targetOrg: qa }\n`,
      'cli'
    );
    expect(selectedProfile.org.auth).toBe('sf-cli');
    expect(selectedProfile.metrics.sfCli.targetOrg).toBe('qa');
  });

  it('merges environment and explicit metrics flags with provenance', async () => {
    const file = `schemaVersion: 1\nmetrics: { enabled: false }\n`;
    const typedOn = await resolveWithFile(
      file,
      undefined,
      { metrics: true },
      {
        API_LENS_METRICS: 'false',
      }
    );
    expect(typedOn.metrics.enabled).toBe(true);
    expect(typedOn.provenance['metrics.enabled']).toBe('cli-flag');

    const typedOff = await resolveWithFile(file.replace('false', 'true'), undefined, {
      metrics: false,
    });
    expect(typedOff.metrics.enabled).toBe(false);
    expect(typedOff.provenance['metrics.enabled']).toBe('cli-flag');

    const envValues = await resolveWithFile(
      'schemaVersion: 1\n',
      undefined,
      {},
      {
        API_LENS_METRICS: 'yes',
        API_LENS_SOQL_DETAILS: 'true',
        API_LENS_AUTH: 'sf-cli',
        SF_TARGET_ORG: 'metrics-org',
      }
    );
    expect(envValues.metrics.enabled).toBe(true);
    expect(envValues.metrics.soqlDetails).toBe(true);
    expect(envValues.org.auth).toBe('sf-cli');
    expect(envValues.metrics.sfCli.targetOrg).toBe('metrics-org');
    expect(envValues.provenance['metrics.enabled']).toBe('env:API_LENS_METRICS');
    expect(envValues.provenance['metrics.soqlDetails']).toBe('env:API_LENS_SOQL_DETAILS');
    expect(envValues.provenance['org.auth']).toBe('env:API_LENS_AUTH');
    expect(envValues.provenance['metrics.sfCli.targetOrg']).toBe('env:SF_TARGET_ORG');

    const blank = await resolveWithFile(
      'schemaVersion: 1\n',
      undefined,
      {},
      {
        API_LENS_METRICS: '',
        API_LENS_SOQL_DETAILS: '',
        API_LENS_AUTH: '',
        SF_TARGET_ORG: '',
      }
    );
    expect(blank.metrics.enabled).toBe(false);
    expect(blank.metrics.soqlDetails).toBe(false);
    expect(blank.org.auth).toBe('jwt');
    expect(blank.metrics.sfCli.targetOrg).toBeNull();
  });

  it('keeps the generated JSON schema synchronized', async () => {
    const generated = JSON.parse(await readFile('api-lens.schema.json', 'utf8')) as unknown;
    expect(generated).toEqual(z.toJSONSchema(ConfigSchema, { io: 'input' }));
  });
});

async function resolveWithFile(
  yaml: string,
  profile?: string,
  flags: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = {}
) {
  const dir = await mkdtemp(join(tmpdir(), 'api-lens-config-test-'));
  const path = join(dir, 'api-lens.config.yaml');
  try {
    await writeFile(path, yaml, 'utf8');
    return await resolveConfig({
      cwd: dir,
      flags: { ...flags, config: path, ...(profile ? { profile } : {}) },
      env,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
