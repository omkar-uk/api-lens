import { redactSecrets } from '../report/sanitize.js';

export function messageOf(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}
