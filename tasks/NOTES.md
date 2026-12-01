# Notes carried between tasks

## Task 01: cases-schema
- Extended `src/contract/schema.ts` with `cases` and `table` keys in the Contract zod schema
- Added `CaseSchema` with: `name` (unique case-insensitive), `body`/`patch` (mutually exclusive), `expectedStatus`, `validation`, `thresholds`, `fixtures`, `tags`, `skip`
- Added `TableSchema` with: `columns`, `rows` (string|number|boolean|null cells), `file` (CSV path)
- Added case-insensitive duplicate case name validation in contract superRefine
- All existing contracts parse unchanged; 23 new schema tests added in `test/contract-schema.test.ts`
- Typecheck and lint pass; full test suite (255 tests) pass
- Updated `src/salesforce/contacts/contacts.v1.put.contract.yaml` with array `cases` (3 test cases using `body` and `patch`)
- Updated `src/salesforce/contacts/contacts.v1.post.contract.yaml` with `table`-driven cases (2 rows with columns: name, firstName, email, expectedStatus)

## Task 02: case-expansion
- Added `src/contract/expand.ts` exporting `expandContract`, `ExpandedCase`, `ContractExpansionError`, and `templateValue`
- Implemented `cases` + `table` expansion: `default` case when absent, case `body`/`patch` (`set` dotted paths with object/array creation, `remove`, rejecting `__proto__`/`constructor`/`prototype`), fixture merge, shallow override for `expectedStatus`/`validation`/`thresholds`, case-insensitive duplicate name checks
- Implemented table row expansion (`name` defaulting to `row N`, `expectedStatus`, comma-separated `tags`), `${col}` typed/interpolated templating with `$${` escape while leaving `{fixture}` placeholders untouched
- Added 29 unit tests in `test/contract-expand.test.ts`; typecheck, lint, and full test suite (284 tests across 27 files) pass

## Task 03: resolved-contract
- Added `src/contracts/types.ts` with the `ResolvedContract` interface (`id`, `origin`, parsed `contract`, absolute `specPath`, `tags`, `skipped`, `warnings`)
- Added `provideContract` in `src/pipeline/steps/contract.ts`; it reuses `loadContract.run` for file flows and takes `contract`/`specPath` from a resolved input otherwise
- Kept both visible phases (`contract`, `contract-validation`): `parseContract` now accepts an already-parsed contract and still applies the write-method and fixture `LIMIT` safety gates via a shared helper
- Extended `ValidateInit` and `ValidateOptions` with optional `resolved`; `validateCommand` signature and file-flow output are unchanged
- Added `test/resolved-contract.test.ts` (unit coverage plus presenter-event parity between file and resolved runs); typecheck, lint, and full suite (290 tests across 28 files) pass
