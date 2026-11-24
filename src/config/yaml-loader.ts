import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseDocument } from 'yaml';

export async function loadYaml<T>(filePath: string): Promise<T> {
  const absolutePath = resolve(process.cwd(), filePath);

  const content = await readFile(absolutePath, 'utf-8');

  const document = parseDocument(content);

  if (document.errors.length > 0) {
    throw new Error(`Invalid YAML:\n${document.errors.map((e) => e.message).join('\n')}`);
  }

  return document.toJS() as T;
}
