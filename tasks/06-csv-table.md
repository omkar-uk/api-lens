# Task 06: CSV table files for table-driven cases

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 02

## Read

`src/contract/expand.ts`, `src/pipeline/steps/contract.ts` (where relative paths are resolved), `tasks/NOTES.md`.

## Do

Support `table.file: data/contacts.csv`:

- Path is resolved relative to the contract file; reject absolute paths and any path that escapes the contract's directory tree after resolving (`..`, symlinks via `realpath`).
- Implement a small RFC 4180 parser in `src/contract/csv.ts` (quotes, escaped quotes, CRLF/LF, embedded newlines, BOM). No new runtime dependency.
- First row is the header and becomes `columns` (if the contract also has `columns`, they must match exactly, else error). Cells are strings; convert to number/boolean/null only for the special columns `expectedStatus` (number) and via explicit typing syntax in the header: `age:number`, `active:boolean`, `note:string`. Untyped columns stay strings.
- Size caps: file <= 1 MB, <= 1000 rows; clear errors with file name and line number.
- Loading happens where the contract file is parsed (before `expandContract`); `expandContract` stays pure and receives rows.
- Update the schema comment from Task 01 and the README (new section "Table-driven tests" with a YAML example and a CSV example).

## Tests

Parser edge cases, typed headers, path escape attempts, caps, mismatch of columns, end-to-end expansion into cases.

**Suggested commit:** `feat(contract): CSV-backed table cases`
