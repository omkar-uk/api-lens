/**
 * config/soql.ts
 *
 * Shared checks for SOQL strings that appear in configuration (for example
 * `generate.fixtureDefaults`). Contract fixtures use the same LIMIT rule.
 */

/** A LIMIT clause with a numeric argument, the rule `fixtures.requireLimit` enforces. */
export const LIMIT_CLAUSE_RE = /\bLIMIT\s+\d+/i;

/**
 * Returns a problem description, or `undefined` when the query is acceptable:
 * one SELECT statement (no `;` outside string literals) and, when
 * `requireLimit` is true, a numeric LIMIT clause.
 */
export function checkFixtureSoql(soql: string, requireLimit: boolean): string | undefined {
  if (!/^\s*SELECT\b/i.test(soql)) return 'must be a single SELECT statement';
  if (hasStatementSeparator(soql)) return 'must be a single SELECT statement (found ";")';
  if (requireLimit && !LIMIT_CLAUSE_RE.test(soql)) return 'must include a LIMIT clause';
  return undefined;
}

function hasStatementSeparator(soql: string): boolean {
  let quoted = false;
  for (let index = 0; index < soql.length; index += 1) {
    const char = soql[index];
    if (char === '\\' && quoted) index += 1;
    else if (char === "'") quoted = !quoted;
    else if (char === ';' && !quoted) return true;
  }
  return false;
}
