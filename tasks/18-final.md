# Task 18: Final verification and docs pass

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** All previous tasks

## Read

`tasks/NOTES.md`, `README.md`, `config.yaml`.

## Do

- Run `npm run typecheck && npm run lint && npm test && npm run format:check && npm run build`.
- Run `npm run schema` and confirm `api-lens.schema.json` has no diff (config schema and JSON schema in sync); validate `config.yaml` against it.
- Regression: with `contracts.source: files` and the three sample contracts, outputs (plain, `--json`, JUnit, Markdown, TUI frames if testable, exit codes 0/1/2) are identical to before Task 01 (compare with `git stash`/a checkout of the commit before Task 01).
- Update README: the three sources, `cases`/`table`/CSV (with examples), `generate` command, flags `--source --case --tag --save-contracts`, env `API_LENS_CONTRACT_SOURCE`, a short "Which source should I use?" table.
- Produce a short summary: what was verified against fakes vs a real org, Salesforce behaviour that is assumed and still unverified (querying `__mdt`/`__c` as the integration user, long text area size), and open follow-ups.

## Don't

No new features.

**Suggested commit:** `chore: final verification and docs`
