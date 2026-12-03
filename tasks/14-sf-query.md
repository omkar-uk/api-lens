# Task 14: Safe SOQL builder and validator (pure)

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 13

## Read

`src/salesforce/client.ts` (existing fixture SOQL checks: `requireLimit`, single statement), `src/config/schema.ts` (testCases), `tasks/NOTES.md`.

## Do

Create `src/contracts/sf-query.ts`:

- `buildTestCaseQuery(config)`: for `custom-metadata`/`custom-setting` return `SELECT <distinct validated field columns> FROM <object> [WHERE ...] [ORDER BY ...] LIMIT <n>`; for `soql` return the user's `query` after validation. Column names come only from the validated `fields` mapping, never from row data.
- `assertSafeSelect(soql)`: single `SELECT` only; strip comments first; reject `;`, DML keywords, `FOR UPDATE`, `FOR VIEW`, `FOR REFERENCE`, `UPDATE TRACKING`, `UPDATE VIEWSTAT`; require a `LIMIT`; reject unbalanced quotes. Reuse the existing fixture SOQL validator where it already does this (do not duplicate; extend it if needed).
- The user-provided `where` and `orderBy` are trusted config but must pass the same checks (they are embedded in a single SELECT, so `;`, comments and a second statement must be rejected).

## Tests

Table-driven: accepted queries and many rejected ones (stacked statements, comments hiding clauses, FOR UPDATE, missing LIMIT, quote tricks), builder output per provider.

**Suggested commit:** `feat(sf-source): safe test-case query builder`
