export function deepMerge<T>(base: T, override: unknown): T {
  // Return override when types are incompatible (arrays, primitives, or null)
  if (
    Array.isArray(base) ||
    Array.isArray(override) ||
    typeof base !== 'object' ||
    base === null ||
    typeof override !== 'object' ||
    override === null
  )
    return override as T;

  // Start with a shallow copy of base as the merge foundation
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };

  // Recursively merge own properties from override into result
  for (const [key, value] of Object.entries(override))
    result[key] = key in result ? deepMerge(result[key], value) : value;

  return result as T;
}
