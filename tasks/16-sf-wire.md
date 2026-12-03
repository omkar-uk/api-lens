# Task 16: Wire the `salesforce` source into `validate` (+ `saveTo`)

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Tasks 04, 12, 15

## Read

`src/cli.ts`, `src/contracts/salesforce-source.ts`, `src/contracts/writer.ts` (Task 11), `tasks/NOTES.md`.

## Do

- When `contracts.source` includes `salesforce`: resolve the shared session once, run the source, merge with other sources, dedupe ids, then run the existing worker pool. Production guard, write gate (a row with POST/PUT/DELETE is refused when `safety.allowWriteMethods` is false, as a clear per-case tool error), `requireLimit` on fixture SOQL from rows, retries and metrics all apply to these contracts.
- `origin` shows in console, TUI, JSON (`source`/`origin` optional keys), JUnit and Markdown (`sf:ApiLens_TestCase__mdt/<id>`).
- `testCases.saveTo` (and `--save-contracts <dir>`): write each resolved contract with the Task 11 writer so the exact tests that ran can be reviewed or replayed offline. Same path-safety rules.
- Remove the "not implemented" error for `salesforce` from Task 07.
- If the source needs Salesforce but `org` credentials are missing, fail early with the existing missing-env message, before running anything.

## Tests

Fake client end to end: mixed `files + salesforce`, a failing row, write-gate refusal, saveTo round trip, filters `--case/--tag`.

**Suggested commit:** `feat(validate): salesforce test-case source`
