# Task 03: Introduce `ResolvedContract` and a `provideContract` step (no behaviour change)

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 02

## Read
`src/pipeline/steps/contract.ts` (`loadContract`, `parseContract`), `src/commands/validate.ts` (pipeline definition + `ValidateInit`), `src/pipeline/runner.ts` (how steps declare inputs/outputs), `src/config/types.ts` (`ValidationPhase`), `src/validation/events.ts` (`PIPELINE_PHASES`).

## Do
1. Create `src/contracts/types.ts`:
```ts
export interface ResolvedContract {
  id: string;                         // file path, or `<file> > <case name>` once cases exist
  caseName?: string;
  origin: { kind: 'files' | 'generate' | 'salesforce'; detail: string; recordId?: string };
  contract: Contract;                 // already parsed by the same zod schema
  specPath: string;                   // absolute path resolved the same way the file flow does it
  tags: string[];
  skipped?: string | true;
  warnings: string[];
}
```
2. Add a `provideContract` step: if the run input has a `resolved: ResolvedContract`, put its `contract`/`specPath` into the pipeline context; otherwise behave exactly like `loadContract` + `parseContract` do today (call them, do not copy their logic). Keep the visible phase names unchanged, so presenters, TUI progress list and JUnit do not change.
3. Extend `ValidateInit` with the optional `resolved`. `validateCommand(contractFile, options)` keeps its signature and behaviour.

## Acceptance
All existing tests pass and the existing demo commands (`--json`, plain, TUI, junit, markdown, multi-contract) produce byte-identical output for contract files. If you have no regression harness, add a Vitest test that runs `validateCommand` through a fake Salesforce client for a file contract and snapshot-compares presenter events before/after.

## Don't
Do not expand cases or add sources yet.

**Suggested commit:** `refactor(pipeline): ResolvedContract and provideContract step`
