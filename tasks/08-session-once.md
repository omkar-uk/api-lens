# Task 08: Resolve the Salesforce session once per run

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 04

## Read

`src/sfcli/session.ts` (`resolveSessionPlan`, production guard), `src/pipeline/steps/salesforce.ts` (`authenticate`), `src/commands/validate.ts`, `src/cli.ts`, `tasks/NOTES.md`.

## Why

Org-based sources must query Salesforce before any contract runs, and many cases per endpoint must not re-authenticate each time.

## Do

- Add `src/contracts/session.ts` that creates a per-run session holder: lazily resolves auth once (JWT or sf-cli, bridge/target-org rules, production guard, userinfo) and exposes `{ accessToken, instanceUrl, apiVersion, ... }` plus a `refresh()` that is single-flight (concurrent callers share one refresh).
- The `authenticate` step uses the shared holder when one is provided in the run input; otherwise behaves exactly as today (single `validateCommand` calls keep working).
- Metrics/bridge sessions stay per contract (they are tied to a request); only the API session is shared.
- A 401/session-expired from any call triggers one shared refresh, then one retry of that call (GET-only rule for the endpoint request step is unchanged).
- Files-only runs must make exactly the same network calls as before (assert in a test: one authentication for N contracts is allowed only if it was already the case; otherwise keep per-contract auth when the shared holder is absent).

## Tests

Concurrent contracts -> one login; refresh single-flight; production guard still blocks; token never appears in output.

**Suggested commit:** `refactor(auth): shared per-run Salesforce session`
