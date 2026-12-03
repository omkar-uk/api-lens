# Task 05: Cache identical fixture queries within a run

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 04

## Read

`src/salesforce/client.ts` (`fetchFixtures`), `src/pipeline/steps/salesforce.ts` (`fetchSoqlFixtures`), `src/cli.ts` (run-level state).

## Do

With many cases per endpoint, the same fixture SOQL would run once per case. Add a run-scoped cache keyed by `(instanceUrl, apiVersion, soql, field)` inside the fetch step:

- Share one `Map<string, Promise<string>>` per CLI run (create it in the CLI, pass through the pipeline init), so concurrent cases await the same promise instead of issuing duplicates.
- Cache only successful values; failures are not cached.
- Disabled by a new config key `fixtures.cache: true|false` (default true; add to the zod schema, JSON schema via `npm run schema`, `config.yaml` comment).
- Never cache across runs and never write it to disk.
- `requireLimit`, empty-result behaviour (`onEmpty`) and error messages must be identical.

## Tests

Two cases with the same SOQL = 1 query call; different SOQL = 2; failure not cached; `fixtures.cache: false` = no sharing.

**Suggested commit:** `perf(fixtures): per-run fixture query cache`
