import { access, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadYaml } from '../src/config/yaml-loader.js';
import { ContractSchema, type Contract } from '../src/contract/schema.js';
import {
  GENERATED_HEADER,
  contractFileName,
  serializeContract,
  writeContracts,
} from '../src/contract/writer.js';

const contract: Contract = ContractSchema.parse({
  spec: 'contacts.v1.api.yaml',
  endpoint: '/services/apexrest/contacts/{contactId}',
  method: 'POST',
  fixtures: {
    contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' },
  },
  body: { id: '{contactId}', firstName: 'Ada', email: 'ada@example.com' },
  expectedStatus: 201,
  validation: { allowExtraFields: true, checkRequestBody: false },
  thresholds: { responseTimeMs: { warn: 100, fail: 200 } },
  cases: [{ name: 'valid', tags: ['smoke'], expectedStatus: 200 }],
  table: {
    columns: ['name', 'email', 'expectedStatus'],
    rows: [['ok', 'ada@example.com', 200]],
  },
});

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe('contract writer', () => {
  it('round-trips through the normal YAML file loader and contract schema', async () => {
    const dir = await tempDir('api-lens-writer-');
    const [result] = await writeContracts(dir, [{ id: 'generated:getContact', contract }]);
    expect(result).toBeDefined();
    const loaded = await loadYaml<unknown>(result!.path);
    expect(ContractSchema.parse(loaded)).toEqual(contract);
    const text = await readFile(result!.path, 'utf8');
    expect(text.startsWith(`${GENERATED_HEADER}\n`)).toBe(true);
  });

  it('writes top-level keys in the documented stable order', () => {
    const text = serializeContract(contract);
    const keys = [
      'spec:',
      'endpoint:',
      'method:',
      'fixtures:',
      'body:',
      'expectedStatus:',
      'validation:',
      'thresholds:',
      'cases:',
      'table:',
    ].map((key) => text.indexOf(`\n${key}`));
    expect(keys.every((index) => index >= 0)).toBe(true);
    expect([...keys].sort((a, b) => a - b)).toEqual(keys);
  });

  it('sanitises ids and keeps traversal attempts inside the output directory', async () => {
    const dir = await tempDir('api-lens-writer-');
    const [result] = await writeContracts(dir, [{ id: '../../../etc/passwd', contract }]);
    expect(result!.fileName).toBe('etc-passwd.contract.yaml');
    expect(dirname(result!.path)).toBe(dir);
    expect(basename(result!.path)).toBe('etc-passwd.contract.yaml');
    expect(await exists(result!.path)).toBe(true);
  });

  it('uses the sanitised id for the file name', () => {
    expect(contractFileName('generated:getContact')).toBe('generated-getcontact.contract.yaml');
    expect(contractFileName('  ')).toBe('contract.contract.yaml');
    expect(contractFileName('..')).toBe('contract.contract.yaml');
  });

  it('skips existing files unless overwrite is requested', async () => {
    const dir = await tempDir('api-lens-writer-');
    const path = join(dir, contractFileName('generated:getContact'));
    await mkdir(dir, { recursive: true });
    await writeFile(path, 'sentinel');

    const [skipped] = await writeContracts(dir, [{ id: 'generated:getContact', contract }]);
    expect(skipped!.status).toBe('skipped-existing');
    expect(skipped!.written).toBe(false);
    expect(await readFile(path, 'utf8')).toBe('sentinel');

    const [replaced] = await writeContracts(dir, [{ id: 'generated:getContact', contract }], {
      overwrite: true,
    });
    expect(replaced!.status).toBe('created');
    expect(await readFile(path, 'utf8')).toMatch(new RegExp(`^${GENERATED_HEADER}`));
  });

  it('never follows an existing output symlink, even with overwrite', async () => {
    const dir = await tempDir('api-lens-writer-');
    const outside = await tempDir('api-lens-outside-');
    const target = join(outside, 'outside.txt');
    await writeFile(target, 'keep me');
    await mkdir(dir, { recursive: true });
    await symlink(target, join(dir, 'generated-getcontact.contract.yaml'));

    await expect(
      writeContracts(dir, [{ id: 'generated:getContact', contract }], { overwrite: true })
    ).rejects.toThrow(/symbolic link/);
    expect(await readFile(target, 'utf8')).toBe('keep me');
  });

  it('does not write anything in a dry run', async () => {
    const dir = await tempDir('api-lens-writer-');
    const [result] = await writeContracts(dir, [{ id: 'generated:getContact', contract }], {
      dryRun: true,
    });
    expect(result!.status).toBe('created');
    expect(result!.written).toBe(false);
    expect(await exists(result!.path)).toBe(false);
    expect(await exists(dir)).toBe(true);
  });

  it('rejects two ids that collapse to the same file name', async () => {
    const dir = await tempDir('api-lens-writer-');
    await expect(
      writeContracts(dir, [
        { id: 'a/b', contract },
        { id: 'a-b', contract },
      ])
    ).rejects.toThrow(/same output file/);
  });

  it('resolves relative output paths under the supplied directory', async () => {
    const dir = await tempDir('api-lens-writer-');
    const [result] = await writeContracts(
      resolve(dir, 'nested', 'out'),
      [{ id: 'generated:getContact', contract }],
      {}
    );
    expect(result!.path).toBe(resolve(dir, 'nested', 'out', 'generated-getcontact.contract.yaml'));
    expect(await exists(result!.path)).toBe(true);
  });
});
