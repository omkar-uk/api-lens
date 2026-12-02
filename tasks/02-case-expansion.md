# Task 02: Pure case-expansion function

> **Project:** `api-lens`, a TypeScript CLI (strict TS, ESM with `.js` import suffixes, zod 4, Commander 15, Vitest, Prettier width 100 / single quotes, Node >= 22.19) that validates live Salesforce Apex REST endpoints against OpenAPI contracts.
> **How to work:** this is ONE small task. Read only the files listed under "Read". Do not read the whole repo. Do only what the task says, nothing from other tasks. Existing behaviour and output must not change unless the task says so.
> **Before you start:** read `tasks/NOTES.md` if it exists (decisions from earlier tasks). **When done:** run `npm run typecheck && npm run lint && npm test`, append 3-6 lines to `tasks/NOTES.md` (what you added, exact file paths, any decision or deviation), and stop. Suggested commit message is at the bottom.
> File paths below come from the current layout; if one is missing, search for the closest match rather than guessing.

**Depends on:** Task 01

## Read
`src/contract/schema.ts` (the type, after Task 01), `tasks/NOTES.md`.

## Do
Create `src/contract/expand.ts` with a pure function (no I/O, no network):

```ts
export interface ExpandedCase {
  id: string;            // `default` when the contract has no cases/table, else the case name
  name: string;
  skipped?: string | true;
  tags: string[];
  contract: Contract;    // a full single-body Contract: no `cases`, no `table`
}
export function expandContract(contract: Contract): ExpandedCase[];
```

Semantics:
- No `cases` and no `table`: return one case, id `default`, contract unchanged.
- `cases` first (in order), then `table` rows. All names unique across both; clash = throw a typed `ContractExpansionError` naming the duplicate.
- Base body = contract `body`. Case `body` replaces it. Case `patch` deep-clones the base body then applies `set` (dotted paths, creating objects, arrays by numeric segment) and `remove`. Reject `__proto__`, `constructor`, `prototype` path segments.
- `fixtures`: case fixtures merged over contract fixtures by name (case wins). `expectedStatus`, `validation`, `thresholds`: case value wins over contract value (shallow override per key).
- Table rows: each row builds a map column -> cell. Special columns: `name` (default `row N`, 1-based), `expectedStatus` (number), `tags` (comma separated string). Every other column is available to templating. Template the contract `body` (and `patch.set` values if any) by replacing `${col}`:
  - a string that is exactly `${col}` becomes the typed cell value (number/boolean/null stay typed);
  - `${col}` inside a longer string is string-interpolated;
  - `$${` is an escape for a literal `${`;
  - unknown column = throw `ContractExpansionError` naming the column.
  - Existing `{fixtureName}` placeholders must be left untouched (different syntax).
- Output contracts have `cases` and `table` removed.

## Tests
Every rule above, including prototype-pollution path rejection, typed substitution, escape, duplicate names, and "contract without cases returns the same contract object content".

## Don't
Do not call it from the runner yet.

**Suggested commit:** `feat(contract): pure case expansion with patch and table templating`
