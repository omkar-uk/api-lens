/**
 * report/sanitize.ts
 *
 * Defensive redaction for diagnostic text that may contain credentials.
 * The validation engine never prints tokens, assertions or private keys, but
 * Salesforce error bodies are outside our control, so the presentation layer
 * scrubs anything that resembles a secret before display.
 */

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SECRET_ASSIGNMENT =
  /\b(access_token|refresh_token|authorization|private_key|privatekey|client_secret|clientsecret|password|secret|assertion|id_token)\b(\s*[:=]\s*)(["']?)[^\s"',}]+(\3)/gi;
const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

export function redactSecrets(text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK, '[redacted private key]')
    .replace(JWT_PATTERN, '[redacted jwt]')
    .replace(BEARER_PATTERN, 'Bearer [redacted]')
    .replace(SECRET_ASSIGNMENT, '$1$2$3[redacted]$3');
}

export function redactFields(value: unknown, keys: readonly string[]): unknown {
  const names = new Set(keys.map((key) => key.toLowerCase()));
  const walk = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(walk);
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item).map(([key, child]) => [
          key,
          names.has(key.toLowerCase()) ? '[redacted]' : walk(child),
        ])
      );
    }
    return item;
  };
  return walk(value);
}

export function redactValidationActual<T extends { field: string; actual?: string }>(
  errors: T[],
  keys: readonly string[]
): T[] {
  const names = new Set(keys.map((key) => key.toLowerCase()));
  return errors.map((error) => {
    const leaf = error.field
      .split(/\s*->\s*/)
      .at(-1)
      ?.toLowerCase();
    return leaf && names.has(leaf) && error.actual !== undefined
      ? { ...error, actual: '[redacted]' }
      : error;
  });
}

/** Strip terminal control sequences and credentials from untrusted text. */
export function safeDiagnostic(text: string): string {
  // eslint-disable-next-line no-control-regex
  const withoutControls = text.replace(
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,
    ''
  );
  return redactSecrets(withoutControls);
}
