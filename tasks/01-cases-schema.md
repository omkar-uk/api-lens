# Task 01: Add `cases` and `table` to the contract schema

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** none (start here)

## Why
Today one contract file = one request body. Like REST Assured / parameterized tests, one endpoint must support several test bodies (positive and negative cases) and table-driven data.

## Read
`src/contract/schema.ts` (the `Contract` zod schema and type), one example contract (`src/salesforce/contacts/*.contract.yaml`).

## Do (schema + unit tests only, no runtime behaviour yet)
Extend the contract zod schema (strict objects, same style as the file) with two optional keys:

```yaml
cases:                       # explicit cases
  - name: valid              # required, unique within the contract
    description: optional text
    body: { ... }            # REPLACES the contract-level body
    patch:                   # OR change the contract-level body (mutually exclusive with body)
      set:    { email: dup@test.com, 'address.city': Pune }   # dotted paths
      remove: [lastName]
    fixtures: { contactId: { soql: "...", field: Id } }       # merged over contract fixtures by name
    expectedStatus: 400      # same type as the contract-level key
    validation: { ... }      # same shape as the contract-level override
    thresholds: { ... }      # same shape as the contract-level override
    tags: [negative]
    skip: false              # boolean or a reason string
table:                       # table-driven cases
  columns: [name, firstName, email, expectedStatus]   # `name`, `expectedStatus`, `tags` are special columns
  rows:
    - [ok, Arvind, a@test.com, 200]
    - [bad email, Arvind, not-an-email, 400]
  file: null                 # optional CSV path (string); the CSV itself is loaded in Task 06
```

Rules: `cases[].name` unique (case-insensitive); `body` and `patch` are mutually exclusive; every table row has exactly `columns.length` cells; cell types are string | number | boolean | null; a table needs `columns` and either `rows` or `file`; `table` placeholders in bodies use `${column}` (document in a comment; implemented in Task 02). Reuse the existing sub-schemas for `fixtures`, `validation`, `thresholds` and `expectedStatus` instead of redefining them. Contracts without `cases`/`table` must parse exactly as before.

## Tests (Vitest, new file next to existing tests)
Valid and invalid combinations above, plus "existing contract still parses unchanged".

## Don't
Do not change the runner, steps, reports or CLI.

**Suggested commit:** `feat(contract): add cases and table keys to contract schema`
