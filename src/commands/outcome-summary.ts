/**
 * commands/outcome-summary.ts
 *
 * Counts the terminal outcomes of a run. Shared by the CLI summary and tests so
 * the numbers that users see cannot drift from the reported outcomes.
 */

import type { RunOutcome } from '../validation/events.js';

export interface OutcomeSummary {
  total: number;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
}

export function summarizeOutcomes(outcomes: readonly { outcome: RunOutcome }[]): OutcomeSummary {
  return {
    total: outcomes.length,
    passed: outcomes.filter(({ outcome }) => outcome.kind === 'report' && outcome.exitCode === 0)
      .length,
    failed: outcomes.filter(({ outcome }) => outcome.exitCode === 1).length,
    errors: outcomes.filter(({ outcome }) => outcome.exitCode === 2).length,
    skipped: outcomes.filter(({ outcome }) => outcome.kind === 'skipped').length,
  };
}
