# Task 04: Run every case of a contract (work list + reporting)

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Tasks 02, 03

## Read

`src/cli.ts` (how paths become work items and run through the worker pool), `src/commands/validate.ts`, `src/report/index.ts`, `src/report/junit.ts`, `src/report/markdown.ts` (names may differ), `src/validation/events.ts`, `tasks/NOTES.md`.

## Do

1. In the CLI work-list builder: after loading/parsing each contract file, call `expandContract` and create one work item per case as a `ResolvedContract` (`id` = `<file> > <case name>`, or just the file for a single `default` case so existing output is unchanged; `origin.kind = 'files'`). A `ContractExpansionError` becomes a tool error (exit 2) for that file only.
2. Skipped cases (`skip`) are reported as skipped (use the existing "skipped" outcome/summary counter if one exists; otherwise add one) and do not call Salesforce.
3. Reporting: where the contract file path is shown (console summary, TUI header, JSON report, JUnit testcase name, Markdown table) show `<file> > <case name>` for named cases. JSON report: add optional keys `contract` (file) and `case` (name); do not rename existing keys. JUnit: one `<testcase>` per case, `classname` = file, `name` = case name.
4. `run.failFast`, `run.concurrency`, `--repeat` apply per work item as they do today.
5. Add `--case <name>` and `--tag <tag>` filters (repeatable, case-insensitive match); filters that match nothing exit 2 with a clear message listing available case names.

## Tests

A fake-client integration test with a contract with 3 cases (pass, status mismatch, schema failure): summary counts, per-case names in JSON/JUnit, exit code 1, filtering by `--case`, skipped case.

## Don't

No config changes, no fixture caching, no new sources.

**Suggested commit:** `feat(validate): run multiple cases per contract with per-case reporting`
