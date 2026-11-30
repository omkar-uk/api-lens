import { existsSync } from 'node:fs';
import { dirname, resolve, join, parse } from 'node:path';

const names = ['api-lens.config.yaml', 'api-lens.config.yml', 'api-lens.config.json'];
export async function discoverConfig(
  cwd: string,
  explicit?: unknown,
  fromEnv?: string
): Promise<string | undefined> {
  const explicitPath = typeof explicit === 'string' && explicit !== '' ? explicit : undefined;
  const selected = explicitPath ?? (fromEnv !== '' ? fromEnv : undefined);
  if (selected !== undefined) {
    const path = resolve(cwd, selected);
    if (!existsSync(path)) throw new Error(`${path}: configuration file does not exist`);
    return path;
  }
  let current = resolve(cwd);
  while (true) {
    for (const name of names) {
      const path = join(current, name);
      if (existsSync(path)) return path;
    }
    const generic = join(current, 'config.yaml');
    if (current === resolve(cwd) && existsSync(generic)) return generic;
    if (existsSync(join(current, '.git')) || current === parse(current).root) return undefined;
    current = dirname(current);
  }
}
