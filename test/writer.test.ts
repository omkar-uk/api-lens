import { lstat, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { ContractSchema, type Contract } from '../src/contract/schema.js';
import {
  GENERATED_HEADER,
  contractFileName,
  sanitizeContractId,
  serializeContract,
  writeContracts,
} from '../src/contract/writer.js';

const contract: Contract = ContractSchema.parse({
  spec: 'specs/contacts.api.yaml',
  endpoint: '/services/apexrest/contacts/{contactId}',
  method: 'PUT',
  fixtures: { contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
  body: { id: '{contactId}', email: 'a@b.com' },
  expectedStatus: 200,
  validation: { allowExtraFields: true },
  thresholds: { responseTimeMs: { warn: 100, fail: 200 } },
});

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'api-lens-writer-'));
}

describe('contract writer', () => {
  it('serialises with a header and stable key order', () => {
    const text = serializeContract(contract);
    expect(text.startsWith(`${GENERATED_HEADER}\n`)).toBe(true);
    const keys = Object.keys(parse(text) as object);
    expect(keys).toEqual([
      'spec',
      'endpoint',
      'method',
      'fixtures',
      'body',
      'expectedStatus',
      'validation',
      'thresholds',
    ]);
  });

  it('round trips through the normal contract schema', () => {
    expect(ContractSchema.parse(parse(serializeContract(contract)))).toEqual(contract);
  });

  it('sanitises ids into safe file names', () => {
    expect(contractFileName('generated:getContact')).toBe('generated-getcontact.contract.yaml');
    expect(sanitizeContractId('../../etc/passwd')).toBe('etc-passwd');
    expect(sanitizeContractId('///')).toBe('contract');
    expect(contractFileName('GET /a/b > case 1')).toMatch(/^[a-z0-9._-]+\.contract\.yaml$/);
  });

  it('never writes outside outDir for hostile ids', async () => {
    const dir = await tempDir();
    const out = join(dir, 'out');
    const results = await writeContracts(out, [{ id: '../../escape', contract }]);
    expect(results[0]?.path.startsWith(out)).toBe(true);
    expect(await readdir(out)).toEqual(['escape.contract.yaml']);
    expect(await readdir(dir)).toEqual(['out']);
  });

  it('does not overwrite unless asked', async () => {
    const out = join(await tempDir(), 'out');
    await writeContracts(out, [{ id: 'a', contract }]);
    const path = join(out, 'a.contract.yaml');
    await writeFile(path, 'edited');
    const skipped = await writeContracts(out, [{ id: 'a', contract }]);
    expect(skipped[0]?.status).toBe('skipped-existing');
    expect(await readFile(path, 'utf8')).toBe('edited');
    const replaced = await writeContracts(out, [{ id: 'a', contract }], { overwrite: true });
    expect(replaced[0]?.status).toBe('created');
    expect(await readFile(path, 'utf8')).toContain(GENERATED_HEADER);
  });

  it('writes nothing on a dry run', async () => {
    const out = join(await tempDir(), 'out');
    const results = await writeContracts(out, [{ id: 'a', contract }], { dryRun: true });
    expect(results[0]).toMatchObject({ status: 'created', written: false });
    await expect(lstat(out)).rejects.toThrow();
  });

  it('rejects ids that map to the same file', async () => {
    const out = join(await tempDir(), 'out');
    await expect(
      writeContracts(out, [
        { id: 'A b', contract },
        { id: 'a-b', contract },
      ])
    ).rejects.toThrow(/same output file/);
  });

  it('refuses to write through a symbolic link', async () => {
    const dir = await tempDir();
    const out = join(dir, 'out');
    await mkdir(out);
    await writeFile(join(dir, 'target.txt'), 'x');
    await symlink(join(dir, 'target.txt'), join(out, 'a.contract.yaml'));
    await expect(writeContracts(out, [{ id: 'a', contract }], { overwrite: true })).rejects.toThrow(
      /symbolic link/
    );
    expect(await readFile(join(dir, 'target.txt'), 'utf8')).toBe('x');
  });
});
