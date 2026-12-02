# Task 13: Config: `testCases` section

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 07

## Read
`src/config/schema.ts`, `src/config/resolve.ts`, `config.yaml`, `tasks/NOTES.md`.

## Do (config only)
```yaml
testCases:
  provider: custom-metadata        # custom-metadata | custom-setting | soql
  object: ApiLens_TestCase__mdt    # custom-metadata: ^[A-Za-z][A-Za-z0-9_]*__mdt$ ; custom-setting: ...__c
  query: null                      # provider soql only
  where: "Active__c = true"
  orderBy: DeveloperName
  limit: 500                       # 1..5000
  fields:                          # contract property -> column API name (identifier or Relationship.Field path)
    id: DeveloperName
    active: Active__c
    spec: Spec__c
    endpoint: Endpoint__c
    method: Method__c
    expectedStatus: ExpectedStatus__c
    body: Body__c
    fixtures: Fixtures__c
    tags: Tags__c
    responseTimeWarnMs: ResponseWarnMs__c
  onInvalidRow: error              # error | warn | skip
  onEmpty: error                   # error | warn
  saveTo: null
```
Strict objects, `.prefault`, profile-overridable. Root `superRefine`: `contracts.source` containing `salesforce` requires a valid section; provider `soql` requires `query` and `fields`; object name patterns by provider; every `fields` value matches the identifier/path regex. Update `config.yaml`, README, JSON schema, `config show`.

## Tests
Schema cases and cross-field rules.

**Suggested commit:** `feat(config): testCases section`
