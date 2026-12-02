# Task 09: Config: `generate` section

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 07

## Read
`src/config/schema.ts`, `src/config/resolve.ts`, `config.yaml`, `tasks/NOTES.md`.

## Do (config only)
Add the `generate` section (strict, `.prefault`, profile-overridable):
```yaml
generate:
  spec: src/salesforce/contacts/contacts.v1.api.yaml   # string | string[]
  outDir: contracts/generated
  overwrite: false
  methods: [GET]            # POST/PUT/DELETE also require safety.allowWriteMethods: true
  include: ['/services/apexrest/**']
  exclude: []
  fixtureDefaults:          # by placeholder / path-parameter name
    contactId: { soql: "SELECT Id FROM Contact ORDER BY CreatedDate DESC LIMIT 1", field: Id }
  bodyFrom: example         # example | schema | none
  bodyBindings: {}          # property name -> fixture name, e.g. id: contactId
  onMissing: skip           # skip | error
```
Root `superRefine`: `contracts.source` containing `generate` requires `generate.spec`; `methods` containing a write method while `safety.allowWriteMethods` is false is a config error with a clear message. `fixtureDefaults.*.soql` must satisfy the existing single-SELECT / `requireLimit` rules (reuse the existing validator). Update `config.yaml`, README, JSON schema, `config show`.

## Tests
Schema cases, the write-method cross check, the `requireLimit` rule on defaults.

**Suggested commit:** `feat(config): generate section`
