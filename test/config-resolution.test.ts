import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config/config-loader.js';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'api-lens-config-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('config discovery and precedence', () => {
  it('prefers named config files over generic config.yaml and stops at .git', async () => {
    const root = await tempDir();
    const child = join(root, 'child');
    await mkdir(child);
    await writeFile(join(root, '.git'), '');
    await writeFile(join(root, 'api-lens.config.yaml'), 'schemaVersion: 1\nrun: { retries: 2 }\n');
    await writeFile(join(child, 'config.yaml'), 'schemaVersion: 1\nrun: { retries: 4 }\n');
    await writeFile(join(child, 'api-lens.config.json'), '{"schemaVersion":1,"run":{"retries":3}}');
    const config = await resolveConfig({ cwd: child, env: {} });
    expect((config['run'] as { retries: number }).retries).toBe(3);
  });

  it('applies file, profile, environment, and flags in order', async () => {
    const root = await tempDir();
    const file = join(root, 'api-lens.config.yaml');
    await writeFile(
      file,
      'schemaVersion: 1\noutput: { format: table }\nprofiles: { ci: { output: { format: junit } } }\n'
    );
    const config = await resolveConfig({
      cwd: root,
      flags: { profile: 'ci', format: 'json' },
      env: { API_LENS_FORMAT: 'table' },
    });
    expect((config['output'] as { format: string }).format).toBe('json');
    expect((config['provenance'] as Record<string, string>)['output.format']).toBe('flag:--format');
  });

  it('errors for an explicit missing file and unknown profiles', async () => {
    const root = await tempDir();
    await expect(
      resolveConfig({ cwd: root, flags: { config: 'missing.yaml' }, env: {} })
    ).rejects.toThrow('does not exist');
    await writeFile(join(root, 'config.yaml'), 'schemaVersion: 1\nprofiles: { ci: {} }\n');
    await expect(resolveConfig({ cwd: root, flags: { profile: 'prod' }, env: {} })).rejects.toThrow(
      'available: ci'
    );
  });

  it('ignores blank env overrides and empty config paths', async () => {
    const root = await tempDir();
    await writeFile(
      join(root, 'config.yaml'),
      'schemaVersion: 1\norg: { loginUrl: https://test.salesforce.com, apiVersion: "61.0" }\n'
    );
    const config = await resolveConfig({
      cwd: root,
      flags: { config: '' },
      env: { API_LENS_CONFIG: '', SF_LOGIN_URL: '', SF_API_VERSION: '' },
    });
    expect(config.org.loginUrl).toBe('https://test.salesforce.com');
    expect(config.org.apiVersion).toBe('61.0');
  });

  it('validates warning and failure thresholds after applying a profile', async () => {
    const root = await tempDir();
    await writeFile(
      join(root, 'api-lens.config.yaml'),
      'schemaVersion: 1\nprofiles: { bad: { thresholds: { responseTimeMs: { warn: 9, fail: 3 } } } }\n'
    );
    await expect(resolveConfig({ cwd: root, flags: { profile: 'bad' }, env: {} })).rejects.toThrow(
      'responseTimeMs.warn'
    );
  });
});
