import SwaggerParser from '@apidevtools/swagger-parser';
import type { OpenAPI } from 'openapi-types';

export async function loadOpenAPISpec(
  specPath: string,
  circularRefs: 'warn' | 'error' = 'warn'
): Promise<OpenAPI.Document> {
  const parser = new SwaggerParser();
  const spec = await parser.dereference(specPath);
  if (parser.$refs.circular && circularRefs === 'error')
    throw new Error('OpenAPI specification contains circular $ref references.');
  return Object.assign(spec as OpenAPI.Document, { __circularRefs: parser.$refs.circular });
}
