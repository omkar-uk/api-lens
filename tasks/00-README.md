# api-lens: contract sources + table-driven cases - task plan

Each file is one small task meant for a model with a limited context window. Do them **in order**, one per session, committing after each. Every task lists what to read, what to do, and a commit message. `tasks/NOTES.md` carries decisions forward (each task appends to it).

## What is being built

1. **Several test bodies per endpoint** (like REST Assured / data-driven tests): `cases:` (named bodies or patches of a base body) and `table:` (rows, optionally from a CSV) inside the normal contract file.
2. **Generate** contracts from the OpenAPI spec (`api-lens generate`, or in memory).
3. **Salesforce-backed test cases**: rows in Custom Metadata, a Custom Setting or a client-defined SOQL query become contracts.
   The validation pipeline (auth, fixtures, request, schema check, metrics, thresholds, reports, exit codes) stays unchanged.

## Order

| #   | Task                                                           | Phase         |
| --- | -------------------------------------------------------------- | ------------- |
| 01  | cases-schema: `cases` / `table` in the contract schema         | A. Cases      |
| 02  | case-expansion: pure `expandContract`                          | A             |
| 03  | resolved-contract: `ResolvedContract` + `provideContract` step | A             |
| 04  | run-cases: one work item per case, reports, `--case/--tag`     | A             |
| 05  | fixture-cache: dedupe identical fixture SOQL per run           | A             |
| 06  | csv-table: `table.file` CSV support                            | A             |
| 07  | config-sources: `contracts.source`, `--source`, env            | B. Plumbing   |
| 08  | session-once: shared per-run Salesforce session                | B             |
| 09  | generate-config: `generate` section                            | C. Generate   |
| 10  | generate-core: spec -> contracts (pure)                        | C             |
| 11  | generate-command: `api-lens generate` + YAML writer            | C             |
| 12  | generate-source: use it in `validate`, coverage                | C             |
| 13  | sf-config: `testCases` section                                 | D. Salesforce |
| 14  | sf-query: safe SOQL builder/validator                          | D             |
| 15  | sf-rows: fetch + map rows to contracts                         | D             |
| 16  | sf-wire: wire into `validate`, `saveTo`                        | D             |
| 17  | sf-metadata: installable metadata + docs                       | D             |
| 18  | final: verification and docs                                   |               |

Tasks 01-06 are useful on their own (multi-body tests, tables, CSV) and can ship before the rest. 09-12 and 13-17 are independent of each other once 07 and 08 are done.

## `cases` / `table` at a glance (target syntax)

```yaml
spec: src/salesforce/contacts/contacts.v1.api.yaml
endpoint: /services/apexrest/contacts
method: POST
body: { firstName: Arvind, lastName: Sharma, email: 'arvind@test.com' } # base body
expectedStatus: 200
cases:
  - name: valid # base body as is
  - name: duplicate email
    patch: { set: { email: 'existing@test.com' } }
    expectedStatus: 400
  - name: missing last name
    patch: { remove: [lastName] }
    expectedStatus: 400
table: # one case per row; ${col} fills the body
  columns: [name, firstName, email, expectedStatus]
  rows:
    - [ok, Arvind, a@test.com, 200]
    - [bad email, Arvind, not-an-email, 400]
```

with the body of the table version written as `{ firstName: '${firstName}', lastName: Sharma, email: '${email}' }`.

## Rules for every task

- Keep tasks small: if a task grows beyond roughly 400 changed lines, stop, commit what is done, and note the remainder in `tasks/NOTES.md`.
- Never weaken safety rules (production guard, write-method gate, `requireLimit`, redaction).
- No second validation path: anything that is not a YAML file still goes through the same zod contract schema.
- Tests are part of each task.
