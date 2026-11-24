import type { OpenAPI } from 'openapi-types';

/**
 * Pre-check: confirm the path, method exist in the spec.
 * If the route is not documented, stop with an error and make no HTTP call.
 *
 * @param spec The resolved, dereferenced OpenAPI specification.
 * @param endpoint The endpoint path from the contract (may include {pathVar} placeholders).
 * @param method The HTTP method (e.g. "GET", "POST").
 * @returns Object with `ok` boolean and `message` string. `ok` is true only if path and method are found.
 */
export function validateRoute(
  spec: OpenAPI.Document,
  endpoint: string,
  method: string
): { ok: boolean; message: string } {
  const paths = spec.paths;

  // Check if the endpoint path exists in the spec
  if (!paths || typeof paths !== 'object' || !(endpoint in paths)) {
    return {
      ok: false,
      message: `Route not documented: "${endpoint}" not found in the OpenAPI specification.`,
    };
  }

  // Check if the HTTP method exists for that path
  // OpenAPI normalizes methods to lowercase, but we try both cases
  const operation = (paths as any)[endpoint][method.toLowerCase()];
  if (!operation) {
    // Also try capitalized method names
    const capitalizedMethod = method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
    const operation2 = (paths as any)[endpoint][capitalizedMethod];
    if (!operation2) {
      return {
        ok: false,
        message: `Method "${method}" not documented for route "${endpoint}".`,
      };
    }
  }

  // Note: response code validation happens after the actual call,
  // because we don't know which status code the live endpoint will return.
  // The spec may have multiple response codes documented for the method.

  return { ok: true, message: 'Route pre-check passed.' };
}
