# Task 17: Installable Salesforce metadata example and docs

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 13

## Read

`README.md` (config section), `tasks/NOTES.md`. No source code changes.

## Do

- Add `salesforce/metadata/` (SFDX source format): custom metadata type `ApiLens_TestCase__mdt` with fields matching the default `fields` mapping: `Active__c` (checkbox), `Spec__c` (text), `Endpoint__c` (text 255), `Method__c` (picklist GET/POST/PUT/DELETE), `ExpectedStatus__c` (number), `Body__c` (long text area, JSON), `Fixtures__c` (long text area, JSON), `Tags__c` (text), `ResponseWarnMs__c` (number); 3 sample records (a GET, a POST valid case, a POST duplicate-email case 400).
- README section "Defining test cases in Salesforce": deploy with `sf project deploy start`, edit records in Setup, mapping to config, JSON column examples, security note (anyone who can edit this metadata can make api-lens run read-only SOQL as the integration user), and which permissions the integration user needs to read the type. State only what you can verify; otherwise write "verify in your org".
- Document custom settings and the `soql` provider with one short example each.

## Acceptance

Files are valid SFDX format (check names/paths against the Salesforce metadata docs you can read; do not invent attributes). Prettier passes for the README.

**Suggested commit:** `docs(sf-source): metadata example and guide`
