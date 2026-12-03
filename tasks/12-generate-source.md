# Task 12: Use `generate` as a contract source in `validate`

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Tasks 04, 07, 08, 10

## Read

`src/cli.ts` (work-list builder, source selection from Task 07), `src/contracts/generate.ts`, `src/contracts/types.ts`, `src/contract/expand.ts`, `tasks/NOTES.md`.

## Do

- Implement the `generate` source: when `contracts.source` includes `generate`, build contracts in memory with `buildContractsFromSpec`, run them through `expandContract`, produce `ResolvedContract`s with `origin.kind = 'generate'`, `origin.detail = the operation id`.
- The list is merged with other sources; duplicate ids are an error.
- Untested operations (spec operations with no contract) are printed as warnings in the run summary; JSON report gets a top-level optional `coverage: { total, tested, untested: [{operation, reason}] }`. Exit code unchanged unless the new config key `validation.failOnUntested: true` is set (add to schema/JSON schema), then exit 1.
- Remove the "not implemented" error for `generate` from Task 07.

## Tests

Fake client run over a generated source, coverage block, `failOnUntested`, duplicate id error, write gating still enforced.

**Suggested commit:** `feat(validate): generate source with coverage`
