# Task 07: Config: `contracts.source`, `--source`, env (config only)

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 04

## Read
`src/config/schema.ts`, `src/config/resolve.ts`, `src/config/env.ts`, `src/cli.ts` (flag handling with `getOptionValueSource`), `config.yaml`, `tasks/NOTES.md`.

## Do (configuration only; the only source that works is `files`)
Add to the zod schema (strict objects, `.prefault`, same conventions). The `generate` and `testCases` sections come in Tasks 09 and 13, not here:
```yaml
contracts:
  source: files          # files | generate | salesforce, or a list: [files, salesforce]
```
So in this task add ONLY `contracts.source` (enum or non-empty unique list; normalised to an array in the resolved config), the CLI flag `--source <files|generate|salesforce>` (repeatable or comma separated; provenance `cli-flag`), env `API_LENS_CONTRACT_SOURCE` (blank ignored), profile override support, `config show` provenance, `config.yaml` comment, README config section, regenerated `api-lens.schema.json`.
Selecting `generate` or `salesforce` before they exist must fail with a clear "not implemented yet" tool error (exit 2) so nothing silently does the wrong thing.

## Tests
Schema, precedence file < profile < env < flag, normalisation, blank env, invalid values.

**Suggested commit:** `feat(config): contracts.source option`
