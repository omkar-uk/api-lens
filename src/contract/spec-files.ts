/**
 * contracts/spec-files.ts
 *
 * Finds the OpenAPI specification files `generate.specs` points at. An entry
 * can be a file, a directory (searched recursively for .yaml/.yml/.json files)
 * or a glob. Files that are not OpenAPI/Swagger documents (for example contract
 * files that live in the same folder) are skipped and reported.
 */

import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { glob } from 'tinyglobby';
import { parse } from 'yaml';

export interface DiscoveredSpecs {
  /** Absolute paths of OpenAPI documents, sorted and de-duplicated. */
  files: string[];
  /** Candidate files that are not OpenAPI documents. */
  skipped: { file: string; reason: string }[];
}

export class SpecDiscoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpecDiscoveryError';
  }
}

const SPEC_EXTENSIONS = '*.{yaml,yml,json}';
const IGNORE = ['**/node_modules/**', '**/dist/**'];

export async function discoverSpecFiles(
  specs: string | readonly string[],
  baseDir: string
): Promise<DiscoveredSpecs> {
  const entries = typeof specs === 'string' ? [specs] : specs;
  const candidates = new Set<string>();
  const explicit = new Set<string>();

  for (const entry of entries) {
    const absolute = resolve(baseDir, entry);
    const kind = await statKind(absolute);
    if (kind === 'file') {
      candidates.add(absolute);
      explicit.add(absolute);
    } else if (kind === 'directory') {
      const found = await glob(`**/${SPEC_EXTENSIONS}`, {
        cwd: absolute,
        ignore: IGNORE,
        absolute: true,
        onlyFiles: true,
      });
      if (found.length === 0)
        throw new SpecDiscoveryError(`generate.specs: no .yaml/.yml/.json files in "${entry}".`);
      for (const file of found) candidates.add(resolve(file));
    } else if (/[*?{}[\]]/.test(entry)) {
      const found = await glob(entry, {
        cwd: baseDir,
        ignore: IGNORE,
        absolute: true,
        onlyFiles: true,
      });
      if (found.length === 0)
        throw new SpecDiscoveryError(`generate.specs: pattern "${entry}" matched no files.`);
      for (const file of found) candidates.add(resolve(file));
    } else {
      throw new SpecDiscoveryError(`generate.specs: "${entry}" does not exist.`);
    }
  }

  const files: string[] = [];
  const skipped: DiscoveredSpecs['skipped'] = [];
  for (const file of [...candidates].sort()) {
    const problem = await openApiProblem(file);
    if (problem === undefined) files.push(file);
    // A file named explicitly must be a spec; one found by scanning may just be a neighbour.
    else if (explicit.has(file)) throw new SpecDiscoveryError(`generate.specs: ${file} ${problem}`);
    else skipped.push({ file, reason: problem });
  }
  if (files.length === 0)
    throw new SpecDiscoveryError('generate.specs: no OpenAPI specification files were found.');
  return { files, skipped };
}

async function statKind(path: string): Promise<'file' | 'directory' | undefined> {
  try {
    const info = await stat(path);
    return info.isDirectory() ? 'directory' : info.isFile() ? 'file' : undefined;
  } catch {
    return undefined;
  }
}

/** Returns why a file is not an OpenAPI 3.x / Swagger 2.0 document, or undefined when it is one. */
async function openApiProblem(file: string): Promise<string | undefined> {
  let document: unknown;
  try {
    document = parse(await readFile(file, 'utf8'));
  } catch {
    return 'is not valid YAML or JSON';
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document))
    return 'is not an OpenAPI document';
  const record = document as Record<string, unknown>;
  return typeof record['openapi'] === 'string' || typeof record['swagger'] === 'string'
    ? undefined
    : 'has no "openapi" or "swagger" version key';
}
