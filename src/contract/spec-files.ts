/**
 * contracts/spec-files.ts
 *
 * Responsible for discovering and validating OpenAPI/Swagger specification files
 * that `generate.specs` configuration points at. An entry can be:
 *   - A direct file path (absolute or relative to baseDir)
 *   - A directory path (recursively searched for .yaml, .yml, .json files)
 *   - A glob pattern matching specification files
 *
 * Files that are not valid OpenAPI/Swagger documents (e.g. contract files living
 * in the same folder) are skipped and reported in the `skipped` output.
 *
 * Throws SpecDiscoveryError if no specification files are found or if an explicit
 * file is not a valid OpenAPI document.
 */

export interface DiscoveredSpecs {
  /** Absolute paths of OpenAPI documents, sorted and de-duplicated. */
  files: string[];
  /** Candidate files that are not OpenAPI documents, with reasons. */
  skipped: { file: string; reason: string }[];
}

import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { glob } from 'tinyglobby';
import { parse } from 'yaml';

export class SpecDiscoveryError extends Error {
  /** Error thrown when specification file discovery fails. */
  constructor(message: string) {
    super(message);
    this.name = 'SpecDiscoveryError';
  }
}

/** Glob pattern used to find OpenAPI specification files (.yaml, .yml, .json) when scanning directories. */
const SPEC_EXTENSIONS = '*.{yaml,yml,json}';

/** Patterns ignored when scanning for specification files (node_modules and dist directories). */
const IGNORE = ['**/node_modules/**', '**/dist/**'];

export async function discoverSpecFiles(
  specs: string | readonly string[],
  baseDir: string
): Promise<DiscoveredSpecs> {
  /** Entry points for specification files: either a string or array of strings.
   * Each entry can be a file path, directory path, or glob pattern. */
  const entries = typeof specs === 'string' ? [specs] : specs;
  /** Track files that were explicitly specified (vs. discovered by scanning a directory).
   * These are treated as mandatory specs and must pass validation. */
  const candidates = new Set<string>();
  const explicit = new Set<string>();

  for (const entry of entries) {
    const absolute = resolve(baseDir, entry);
    const kind = await statKind(absolute);
    if (kind === 'file') {
      // Direct file path: add to candidates and mark as explicit.
      candidates.add(absolute);
      explicit.add(absolute);
    } else if (kind === 'directory') {
      // Directory path: recursively search for .yaml/.yml/.json files.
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
      // Glob pattern: match against files in baseDir.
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
      // Entry is neither a file, directory, nor glob pattern.
      throw new SpecDiscoveryError(`generate.specs: "${entry}" does not exist.`);
    }
  }

  const files: string[] = [];
  const skipped: DiscoveredSpecs['skipped'] = [];

  for (const file of [...candidates].sort()) {
    const problem = await openApiProblem(file);
    if (problem === undefined) {
      // File passed OpenAPI validation; add to the discovered files list.
      files.push(file);
    } else if (explicit.has(file)) {
      // An explicitly-named file must be a valid OpenAPI document.
      throw new SpecDiscoveryError(`generate.specs: ${file} ${problem}`);
    } else {
      // File found by scanning but not a valid OpenAPI doc; skip it.
      skipped.push({ file, reason: problem });
    }
  }
  
  if (files.length === 0)
    throw new SpecDiscoveryError('generate.specs: no OpenAPI specification files were found.');
  return { files, skipped };
}

async function statKind(path: string): Promise<'file' | 'directory' | undefined> {
  /** Determine whether a path refers to a file, directory, or neither/unresolved.
   * Returns 'file' if the path is a regular file, 'directory' if it's a directory,
   * or undefined if the path doesn't exist or stat fails. */
  try {
    const info = await stat(path);
    return info.isDirectory() ? 'directory' : info.isFile() ? 'file' : undefined;
  } catch {
    return undefined;
  }
}

/** Examines a file to determine why it is not a valid OpenAPI 3.x or Swagger 2.0 document.
 * Returns a descriptive string explaining the problem, or `undefined` if the file
 * is a valid OpenAPI/Swagger document. */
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
