export function deepMerge<T>(base: T, override: unknown): T {
  if (
    Array.isArray(base) ||
    Array.isArray(override) ||
    typeof base !== 'object' ||
    base === null ||
    typeof override !== 'object' ||
    override === null
  )
    return override as T;
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override))
    result[key] = key in result ? deepMerge(result[key], value) : value;
  return result as T;
}
