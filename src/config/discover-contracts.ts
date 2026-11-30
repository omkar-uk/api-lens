import { resolve } from 'node:path';
import { glob } from 'tinyglobby';

export interface ContractDiscoveryConfig {
  root: string;
  include: string[];
  exclude: string[];
}

export async function discoverContracts(config: ContractDiscoveryConfig): Promise<string[]> {
  const matches = await glob(config.include, {
    cwd: config.root,
    ignore: ['**/node_modules/**', '**/dist/**', ...config.exclude],
    onlyFiles: true,
  });
  return matches.map((file) => resolve(config.root, file)).sort();
}
