import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverSpecFiles, SpecDiscoveryError } from '../src/contract/spec-files.js';

const OPENAPI = 'openapi: 3.0.3\ninfo: { title: t, version: 1 }\npaths: {}\n';

async function project() {
  const dir = await mkdtemp(join(tmpdir(), 'api-lens-specs-'));
  await mkdir(join(dir, 'specs/contacts'), { recursive: true });
  await mkdir(join(dir, 'specs/accounts'), { recursive: true });
  await writeFile(join(dir, 'specs/contacts/contacts.api.yaml'), OPENAPI);
  await writeFile(
    join(dir, 'specs/accounts/accounts.api.json'),
    JSON.stringify({ swagger: '2.0' })
  );
  await writeFile(join(dir, 'specs/contacts/get.contract.yaml'), 'endpoint: /x\nmethod: GET\n');
  return dir;
}

describe('discoverSpecFiles', () => {
  it('scans a directory recursively and skips non-OpenAPI neighbours', async () => {
    const dir = await project();
    const { files, skipped } = await discoverSpecFiles('specs', dir);
    expect(files.map((f) => f.replace(dir, ''))).toEqual([
      '/specs/accounts/accounts.api.json',
      '/specs/contacts/contacts.api.yaml',
    ]);
    expect(skipped.map((s) => s.file.replace(dir, ''))).toEqual([
      '/specs/contacts/get.contract.yaml',
    ]);
  });

  it('accepts files, globs and mixed lists without duplicates', async () => {
    const dir = await project();
    const { files } = await discoverSpecFiles(
      ['specs/contacts/contacts.api.yaml', 'specs/**/*.api.*', 'specs'],
      dir
    );
    expect(files).toHaveLength(2);
  });

  it('fails clearly for missing paths, empty matches and non-spec files named explicitly', async () => {
    const dir = await project();
    await expect(discoverSpecFiles('nope', dir)).rejects.toThrow(SpecDiscoveryError);
    await expect(discoverSpecFiles('none/**/*.yaml', dir)).rejects.toThrow(/matched no files/);
    await expect(discoverSpecFiles('specs/contacts/get.contract.yaml', dir)).rejects.toThrow(
      /openapi/
    );
  });
});
