import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverContracts } from '../src/config/discover-contracts.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('contract discovery', () => {
  it('ignores node_modules and dist directories at any depth', async () => {
    const root = await mkdtemp(join(tmpdir(), 'api-lens-contracts-'));
    roots.push(root);
    await mkdir(join(root, 'src', 'node_modules', 'x'), { recursive: true });
    await mkdir(join(root, 'src', 'dist', 'nested'), { recursive: true });
    await mkdir(join(root, 'src', 'contracts'), { recursive: true });
    await writeFile(join(root, 'src', 'node_modules', 'x', 'a.contract.yaml'), '');
    await writeFile(join(root, 'src', 'dist', 'nested', 'b.contract.yaml'), '');
    await writeFile(join(root, 'src', 'contracts', 'c.contract.yaml'), '');

    await expect(
      discoverContracts({ root, include: ['**/*.contract.yaml'], exclude: [] })
    ).resolves.toEqual([join(root, 'src', 'contracts', 'c.contract.yaml')]);
  });
});
