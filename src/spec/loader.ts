import { resolve } from 'node:path';
import SwaggerParser from '@apidevtools/swagger-parser';
import type { OpenAPI } from 'openapi-types';

type Loaded = OpenAPI.Document & { __circularRefs?: boolean };

/**
 * Specs are parsed once per run and shared. Callers only read the dereferenced
 * document (the validator copies schemas before normalising them), so sharing
 * is safe. Failed loads are not cached.
 */
const cache = new Map<string, Promise<Loaded>>();

export function clearSpecCache(): void {
  cache.clear();
}

export function loadOpenAPISpec(
  specPath: string,
  circularRefs: 'warn' | 'error' = 'warn'
): Promise<OpenAPI.Document> {
  const location = /^[a-z][a-z0-9+.-]*:\/\//i.test(specPath) ? specPath : resolve(specPath);
  const key = `${circularRefs}\0${location}`;
  let pending = cache.get(key);
  if (pending === undefined) {
    pending = parseSpec(specPath, circularRefs);
    cache.set(key, pending);
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
  }
  return pending;
}

async function parseSpec(specPath: string, circularRefs: 'warn' | 'error'): Promise<Loaded> {
  const parser = new SwaggerParser();
  const spec = await parser.dereference(specPath);
  if (parser.$refs.circular && circularRefs === 'error')
    throw new Error('OpenAPI specification contains circular $ref references.');
  return Object.assign(spec as OpenAPI.Document, { __circularRefs: parser.$refs.circular });
}
