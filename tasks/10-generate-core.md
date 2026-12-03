# Task 10: Generate contracts from an OpenAPI spec (pure builder)

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Tasks 02, 09

## Read

`src/spec/loader.ts`, `src/pipeline/steps/spec.ts` (`checkRoute`, how endpoint/servers paths are matched), `src/contract/schema.ts`, `src/config/schema.ts` (generate section), `tasks/NOTES.md`.

## Do

Create `src/contracts/generate.ts`:

```ts
export interface GenerateResult {
  contracts: ResolvedContract[];
  untested: { operation: string; reason: string }[];
}
export function buildContractsFromSpec(
  spec: OpenAPI.Document,
  specPath: string,
  options: GenerateConfig,
  safety: { allowWriteMethods: boolean }
): GenerateResult;
```

- One contract per operation under `paths` that matches `methods`, `include`, `exclude`. Stable id: `generated:<operationId or METHOD path>`. `endpoint` is the full Apex REST path exactly as `checkRoute` expects it.
- Path parameters bind to `fixtureDefaults.<name>` as `{name}` placeholders and add the fixture; a missing default follows `onMissing` (`skip` -> goes to `untested` with the reason; `error` -> throw a typed error listing every problem).
- Write methods: only if listed in `methods` AND `safety.allowWriteMethods`; otherwise throw a clear error.
- Request body (POST/PUT/PATCH only): `bodyFrom: example` uses `requestBody...example`; if the spec has an `examples` map, create ONE CASE PER EXAMPLE (using the new `cases` key, case name = example key) instead of one body. `schema` builds a minimal body from required properties using `example`, `default`, `enum[0]`, then a type/format default (email, date-time, uuid, integer...). `none` sends no body. `bodyBindings` replaces matching property values with `{fixtureName}` placeholders. A required property with no source value follows `onMissing`.
- `expectedStatus` defaults to the lowest documented 2xx response.
- Every produced contract must pass the zod contract schema (call it, don't trust yourself).

## Tests

Examples map -> cases, schema fallback with formats, missing fixture skip/error, write gating, include/exclude globs, stable ids, contracts re-validate against the schema.

## Don't

No file writing, no CLI wiring.

**Suggested commit:** `feat(generate): build contracts from OpenAPI operations`
