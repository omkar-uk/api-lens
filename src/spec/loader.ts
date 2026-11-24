import SwaggerParser from '@apidevtools/swagger-parser';
import type { OpenAPI } from 'openapi-types';

export async function loadOpenAPISpec(specPath: string): Promise<OpenAPI.Document> {
  const spec = await SwaggerParser.dereference(specPath);

  return spec as OpenAPI.Document;
}
