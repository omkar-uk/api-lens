import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config/config-loader.js';
import { parseSourceList } from '../src/config/env.js';
import { ConfigSchema } from '../src/config/schema.js';

async function resolveWith(
  yaml: string,
  options: { flags?: Record<string, unknown>; env?: NodeJS.ProcessEnv } = {}
) {
  const dir = await mkdtemp(join(tmpdir(), 'api-lens-cfg-'));
  await writeFile(join(dir, 'config.yaml'), yaml);
  return resolveConfig({ cwd: dir, flags: options.flags ?? {}, env: options.env ?? {} });
}

describe('contracts.source', () => {
  it('defaults to ["files"]', async () => {
    const config = await resolveWith('schemaVersion: 1\n');
    expect(config.contracts.source).toEqual(['files']);
    expect(config.provenance['contracts.source']).toBe('default');
  });

  it('normalises a string and accepts a list', async () => {
    expect(
      (await resolveWith('schemaVersion: 1\ncontracts: { source: salesforce }\n')).contracts.source
    ).toEqual(['salesforce']);
    expect(
      (await resolveWith('schemaVersion: 1\ncontracts: { source: [files, salesforce] }\n'))
        .contracts.source
    ).toEqual(['files', 'salesforce']);
  });

  it.each(['[]', '[files, files]', 'ftp', '[files, ftp]'])('rejects %s', async (value) => {
    await expect(
      resolveWith(`schemaVersion: 1\ncontracts: { source: ${value} }\n`)
    ).rejects.toThrow(/contracts\.source/);
  });

  it('applies file < profile < env < flag', async () => {
    const yaml =
      'schemaVersion: 1\ngenerate: { specs: a.yaml }\ncontracts: { source: files }\n' +
      'profiles: { p: { contracts: { source: salesforce } } }\n';
    const file = await resolveWith(yaml);
    expect(file.contracts.source).toEqual(['files']);
    expect(file.provenance['contracts.source']).toBe('file');

    const profile = await resolveWith(yaml, { flags: { profile: 'p' } });
    expect(profile.contracts.source).toEqual(['salesforce']);
    expect(profile.provenance['contracts.source']).toBe('profile:p');

    const env = await resolveWith(yaml, {
      flags: { profile: 'p' },
      env: { API_LENS_CONTRACT_SOURCE: 'files, generate' },
    });
    expect(env.contracts.source).toEqual(['files', 'generate']);
    expect(env.provenance['contracts.source']).toBe('env:API_LENS_CONTRACT_SOURCE');

    const flag = await resolveWith(yaml, {
      flags: { profile: 'p', source: ['generate'] },
      env: { API_LENS_CONTRACT_SOURCE: 'files' },
    });
    expect(flag.contracts.source).toEqual(['generate']);
    expect(flag.provenance['contracts.source']).toBe('cli-flag');
  });

  it('ignores a blank environment value', async () => {
    const config = await resolveWith('schemaVersion: 1\ncontracts: { source: salesforce }\n', {
      env: { API_LENS_CONTRACT_SOURCE: '  ' },
    });
    expect(config.contracts.source).toEqual(['salesforce']);
  });

  it('splits repeated and comma separated values', () => {
    expect(parseSourceList(['files,generate', ' salesforce ', ''])).toEqual([
      'files',
      'generate',
      'salesforce',
    ]);
  });
});

describe('generate section', () => {
  const parse = (value: unknown) =>
    ConfigSchema.safeParse({ schemaVersion: 1, ...(value as object) });
  const messages = (result: ReturnType<typeof parse>) =>
    result.success ? [] : result.error.issues.map((issue) => issue.message);

  it('has defaults', () => {
    const result = parse({});
    expect(result.success && result.data.generate).toMatchObject({
      outDir: 'contracts/generated',
      overwrite: false,
      methods: ['GET'],
      include: ['/services/apexrest/**'],
      bodyFrom: 'example',
      onMissing: 'skip',
    });
  });

  it('requires generate.specs when the source includes generate', () => {
    expect(messages(parse({ contracts: { source: 'generate' } })).join()).toMatch(
      /generate\.specs/
    );
    expect(
      parse({ contracts: { source: 'generate' }, generate: { specs: ['specs/'] } }).success
    ).toBe(true);
  });

  it('rejects write methods unless safety.allowWriteMethods is true', () => {
    expect(messages(parse({ generate: { methods: ['GET', 'POST'] } })).join()).toMatch(
      /allowWriteMethods/
    );
    expect(
      parse({ safety: { allowWriteMethods: true }, generate: { methods: ['GET', 'POST'] } }).success
    ).toBe(true);
  });

  it('applies the SOQL rules to fixtureDefaults', () => {
    const soql = (query: string, fixtures?: object) =>
      parse({
        ...(fixtures ? { fixtures } : {}),
        generate: { fixtureDefaults: { id: { soql: query, field: 'Id' } } },
      });
    expect(messages(soql('SELECT Id FROM Contact')).join()).toMatch(/LIMIT/);
    expect(soql('SELECT Id FROM Contact', { requireLimit: false }).success).toBe(true);
    expect(messages(soql('SELECT Id FROM Contact LIMIT 1; SELECT Id FROM Account')).join()).toMatch(
      /single SELECT/
    );
    expect(messages(soql('DELETE FROM Contact LIMIT 1')).join()).toMatch(/single SELECT/);
    expect(soql('SELECT Id FROM Contact LIMIT 1').success).toBe(true);
  });

  it('checks generate rules inside profiles', () => {
    const result = parse({
      profiles: { p: { contracts: { source: 'generate' } } },
    });
    expect(messages(result).join()).toMatch(/generate\.specs/);
  });

  it('rejects unknown keys', () => {
    expect(parse({ generate: { bodyfrom: 'schema' } }).success).toBe(false);
  });
});
