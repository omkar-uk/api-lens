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
