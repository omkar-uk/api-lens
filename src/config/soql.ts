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

// ---------------------------------------------------------------------------
// Safe SELECT checks (testCases / Salesforce-hosted queries)
// ---------------------------------------------------------------------------

export interface SafeSelectOptions {
  /** Require a numeric LIMIT clause. Defaults to true. */
  requireLimit?: boolean;
}

/**
 * Replaces `//` line comments and block comments with a space, leaving string
 * literals untouched. A comment can therefore never hide a keyword from the
 * checks below. An unterminated block comment is dropped to the end.
 */
export function stripSoqlComments(soql: string): string {
  let output = '';
  let quoted = false;
  for (let index = 0; index < soql.length; index += 1) {
    const char = soql[index] ?? '';
    const next = soql[index + 1];
    if (quoted) {
      output += char;
      if (char === '\\' && next !== undefined) {
        output += next;
        index += 1;
      } else if (char === "'") quoted = false;
    } else if (char === "'") {
      quoted = true;
      output += char;
    } else if (char === '/' && next === '/') {
      while (index < soql.length && soql[index] !== '\n') index += 1;
      output += ' ';
    } else if (char === '/' && next === '*') {
      const end = soql.indexOf('*/', index + 2);
      index = end === -1 ? soql.length : end + 1;
      output += ' ';
    } else output += char;
  }
  return output;
}

/** True when a single quote is opened and never closed. */
export function hasUnbalancedQuotes(soql: string): boolean {
  let quoted = false;
  for (let index = 0; index < soql.length; index += 1) {
    const char = soql[index];
    if (char === '\\' && quoted) index += 1;
    else if (char === "'") quoted = !quoted;
  }
  return quoted;
}

/** Replaces the contents of string literals so keyword checks ignore data. */
function maskStringLiterals(soql: string): string {
  let output = '';
  let quoted = false;
  for (let index = 0; index < soql.length; index += 1) {
    const char = soql[index] ?? '';
    if (!quoted) {
      if (char === "'") quoted = true;
      output += char;
    } else if (char === '\\') {
      index += 1;
      output += '  ';
    } else if (char === "'") {
      quoted = false;
      output += char;
    } else output += ' ';
  }
  return output;
}

const DML_KEYWORD_RE = /\b(INSERT|UPDATE|DELETE|UPSERT|MERGE|UNDELETE)\b/i;
const LOCKING_CLAUSES: readonly [RegExp, string][] = [
  [/\bFOR\s+UPDATE\b/i, 'FOR UPDATE'],
  [/\bFOR\s+VIEW\b/i, 'FOR VIEW'],
  [/\bFOR\s+REFERENCE\b/i, 'FOR REFERENCE'],
  [/\bUPDATE\s+TRACKING\b/i, 'UPDATE TRACKING'],
  [/\bUPDATE\s+VIEWSTAT\b/i, 'UPDATE VIEWSTAT'],
];

/**
 * Returns a problem description, or `undefined` when `soql` is one read-only
 * SELECT statement. Comments are stripped first; then `;`, DML keywords,
 * `FOR UPDATE` / `FOR VIEW` / `FOR REFERENCE`, `UPDATE TRACKING`,
 * `UPDATE VIEWSTAT`, unbalanced quotes and (by default) a missing LIMIT are
 * rejected. Builds on `checkFixtureSoql` for the SELECT, `;` and LIMIT rules.
 */
export function checkSafeSelect(soql: string, options: SafeSelectOptions = {}): string | undefined {
  const stripped = stripSoqlComments(soql);
  if (hasUnbalancedQuotes(stripped)) return 'has an unbalanced quote';
  const masked = maskStringLiterals(stripped);
  const base = checkFixtureSoql(masked, options.requireLimit !== false);
  if (base) return base;
  for (const [pattern, label] of LOCKING_CLAUSES)
    if (pattern.test(masked)) return `must not use ${label}`;
  const dml = DML_KEYWORD_RE.exec(masked);
  if (dml) return `must not contain the DML keyword ${dml[1]?.toUpperCase()}`;
  return undefined;
}

/**
 * Returns a problem description, or `undefined` when a `where` / `orderBy`
 * fragment is acceptable: no `;`, no comments, balanced quotes, and none of the
 * statements or locking clauses `checkSafeSelect` rejects.
 */
export function checkSoqlFragment(fragment: string): string | undefined {
  if (stripSoqlComments(fragment) !== fragment) return 'must not contain comments';
  if (hasUnbalancedQuotes(fragment)) return 'has an unbalanced quote';
  const masked = maskStringLiterals(fragment);
  if (hasStatementSeparator(masked) || masked.includes(';')) return 'must not contain ";"';
  for (const [pattern, label] of LOCKING_CLAUSES)
    if (pattern.test(masked)) return `must not use ${label}`;
  const dml = DML_KEYWORD_RE.exec(masked);
  if (dml) return `must not contain the DML keyword ${dml[1]?.toUpperCase()}`;
  return undefined;
}
