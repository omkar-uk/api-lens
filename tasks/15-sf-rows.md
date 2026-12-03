# Task 15: Fetch rows and map them to contracts

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Tasks 03, 08, 14

## Read

`src/salesforce/client.ts` (REST query helpers, timeouts, retries), `src/contracts/{types,session,sf-query}.ts`, `src/contract/schema.ts`, `src/contract/expand.ts`, `tasks/NOTES.md`.

## Do

Create `src/contracts/salesforce-source.ts`:

- Fetch with the shared session (Task 08) over the REST query endpoint; follow `nextRecordsUrl` up to `limit`; if more rows exist than `limit`, fail with a clear truncation error. Use the existing timeout/network-retry behaviour.
- Row -> `Contract`: read columns via the `fields` mapping (nested `Relationship.Field` paths supported). `body` and `fixtures` are JSON text: parse with a 256 KB cap, reject duplicate keys and `__proto__`/`constructor`/`prototype` keys. `method` case-insensitive; `expectedStatus` number; `tags` comma separated; rows with `active = false` are dropped (if `active` is not mapped, all rows count); missing `spec` falls back to `generate.spec` or the single configured spec, else error.
- `endpoint` must start with `/services/apexrest/`.
- Validate with the SAME zod contract schema as file contracts (no second validation path). Per-row failures follow `onInvalidRow` (`error` = that row becomes a tool-error work item with exit 2 naming the record Id and the field; `warn` = warning and skip; `skip` = silently skip). `onEmpty` handles zero usable rows.
- Rows with the same (endpoint, method) stay separate cases with distinct ids; id format `sf:<object>/<id column value>`; `origin.recordId` = the Salesforce record Id when selected.
- Sanitise every org-provided string with `safeDiagnostic` before printing and apply `safety.redact` to bodies in notes/reports.

## Tests

Fake client: pagination, truncation, invalid JSON, oversized value, duplicate keys, each `onInvalidRow` mode, `onEmpty`, nested field paths, schema reuse (a row that a file contract would reject is rejected with the same message).

## Don't

No CLI wiring yet.

**Suggested commit:** `feat(sf-source): fetch and map Salesforce test-case rows`
