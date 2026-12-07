# api-lens

A TypeScript command-line tool that checks whether live Salesforce Apex REST endpoints still behave the way their OpenAPI specification says they do, and fails your CI pipeline when they don't.

The validator is deliberately independent of the presentation layer. The same run can be shown in the interactive terminal interface, printed as plain text, or emitted as machine-readable JSON without changing the validation logic or exit codes.

---

## What is this tool?

Salesforce developers often change Apex REST endpoints: a field is renamed, a required property is removed, a number becomes text. Systems that depend on those endpoints then break, and the problem is usually found late, in testing or production.

`api-lens` catches that drift early. For each contract it:

1. Reads the contract YAML and the OpenAPI specification stored in your repository.
2. Logs in to Salesforce using the OAuth JWT Bearer flow.
3. Fetches real test records with SOQL.
4. Calls the live Apex REST endpoint with the configured HTTP method and optional JSON body.
5. Compares the response against the schema for the returned status code.
6. Shows exactly which fields failed and why, then exits with a code your pipeline can act on.

The OpenAPI file in your repository is the **single source of truth**. If the live endpoint disagrees with it, you either fix the Apex code or update the specification before the change is merged.

---

## Features

| Feature                           | What it does                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Interactive terminal UI**       | Shows the contract, the live validation pipeline, the active step and a final report in one restrained view       |
| **Typed presentation boundary**   | The validation engine emits typed events; TUI, plain text and JSON are interchangeable presenters                 |
| **Modular specs**                 | Reads OpenAPI 3.0 YAML that uses `$ref` to share schemas across files and folders                                 |
| **Route pre-check**               | Confirms the path and HTTP method are documented before making any HTTP call                                      |
| **Dynamic test data**             | Fetches real record IDs from the target org with SOQL, so tests never rely on hard-coded IDs                      |
| **Path variable binding**         | Replaces `{placeholders}` in a path with values fetched from Salesforce                                           |
| **Request body support**          | Sends a JSON body for POST/PUT requests, with fixture substitution in body fields                                 |
| **Live endpoint calls**           | Calls the Apex REST endpoint and records the status code and response time                                        |
| **Schema validation**             | Checks the response body against the schema for the returned HTTP status code                                     |
| **Precise error reports**         | Lists every violation with the field path, message, failed rule, expected value and, where safe, the actual value |
| **Error inspector**               | Optionally browse and filter large AJV error collections interactively after a failure                            |
| **CI-friendly exit codes**        | Returns `0` for a pass, `1` for a contract violation and `2` for a tool error                                     |
| **JSON output**                   | Keeps stdout machine-readable for pipelines and other tools                                                       |
| **Markdown report export**        | Writes an aggregated validation summary and details table as a Markdown file                                      |
| **Terminal-aware fallbacks**      | Never draws an interactive UI in CI, pipes, dumb terminals or colourless environments                             |
| **Secure, non-interactive login** | Authenticates with JWT Bearer flow or an existing Salesforce CLI session                                          |
| **Optional Salesforce metrics**   | Collects Apex governor usage and org API usage from the endpoint response header                                  |

---

## Interactive terminal interface

The TUI starts automatically when **both stdin and stdout are TTYs** and no disabling condition applies. It uses the normal terminal screen buffer, not the alternate screen, so the completed validation stays in scrollback after the process exits.

The interface has four parts:

- A small identity header with a context-sensitive keyboard hint.
- A contract block showing the specification, contract file, HTTP method, endpoint and fixture count.
- A validation pipeline with twelve steps. The active row is highlighted, completed rows stay quiet, and failures show the real AJV error under the active step. Metrics and verbose SOQL collection phases appear as skipped when both are disabled.
- A footer with the current state, completed step count and cancellation hint.

There is no fabricated progress percentage. Live text such as `Establishing Salesforce JWT Bearer session` comes from the engine, and timings are measured, not estimated.

```text
  api-lens                                                       [?] Help

  Salesforce Apex REST Contract Validation

  CONTRACT
  Specification   contacts.v1.api.yaml
  Contract        contacts.v1.contract.yaml
  Endpoint        POST /services/apexrest/contacts
  Fixtures        1 SOQL query

  VALIDATION PIPELINE
  ✓  Load contract configuration                                    2 ms
  ✓  Validate contract configuration                                0 ms
  ✓  Load OpenAPI specification                                    18 ms
  ✓  Verify endpoint and HTTP method                                0 ms
  ✓  Salesforce authentication                                    431 ms
  ✓  Fetch SOQL fixtures                                          182 ms
  -  Prepare Salesforce metrics                                  skipped
  ✓  Resolve request variables                                      0 ms
  ✓  Execute Apex REST request                                    142 ms
  -  Collect Salesforce metrics                                  skipped
  ✓  Validate response schema                                       3 ms
  ✓  Generate report                                                0 ms

  RUNNING  12/12                       [?] Help   [Ctrl+C] Cancel
```

The final frame drops the live footer and replaces the in-progress detail with a scrollback-safe result: status, endpoint, method, HTTP status, response time, schema result and the validation errors. On failure the report ends with a hint to rerun with `--inspect`.

### Controls

| Key             | Action                                                                         |
| --------------- | ------------------------------------------------------------------------------ |
| `?`             | Toggle the keyboard-help panel                                                 |
| `Ctrl+C`        | Cancel the run, restore the terminal and terminate                             |
| `j` / `k`       | Move through validation errors in the inspector                                |
| `↑` / `↓`       | Move through validation errors                                                 |
| `PgUp` / `PgDn` | Page through errors                                                            |
| `Home` / `End`  | Jump to the first or last error                                                |
| `/` or `f`      | Start filtering errors by field, rule, expected value, actual value or message |
| `Enter`         | Apply the filter, or close the inspector from the list                         |
| `Esc`           | Clear the filter, or close the inspector when the filter is empty              |
| `q`             | Close the inspector                                                            |

The error inspector opens only after a failed response validation and only when the terminal is interactive. It is available with `--inspect`; `--no-ui` and non-interactive modes print the compact error list instead.

### When the TUI is disabled

The plain presenter is used automatically when any of these is true:

- `--no-ui` is passed.
- `--json` is passed.
- stdin or stdout is not a TTY (pipes, file redirection, test harnesses).
- `CI` is set to a truthy value such as `CI=true`.
- `TERM=dumb`.
- `NO_COLOR` is present in the environment.
- `--no-color` is passed.

`--no-animation` keeps the TUI but removes the spinner and the short startup reveal. `--ascii` replaces Unicode markers and spinners with portable ASCII characters. Colour output uses only the basic 16-colour or 256-colour ANSI palettes; 24-bit colour sequences are never emitted. Status is always conveyed with text and symbols as well as colour.

### Rendering constraints

- Maximum animation rate: 10 frames per second (100 ms interval).
- Resize events recompute the layout immediately.
- Terminal width is clipped before every write; wide CJK characters and combining marks are measured correctly.
- Raw mode, cursor visibility, keypress listeners, resize listeners and signal listeners are restored on success, failure, cancellation and partial-start failures.
- No `process.exit()` is called from the presentation layer before cleanup.

---

## How it works

```mermaid
flowchart TD
    A["api-lens validate contract.yaml"] --> B["Load contract YAML"]
    B --> C["Validate contract fields"]
    C --> D["Load and dereference OpenAPI spec"]
    D --> E{"Path and method in spec?"}
    E -- no --> X["Stop: route not documented, exit 2"]
    E -- yes --> F["Authenticate: JWT Bearer flow"]
    F --> G["Fetch test records via SOQL"]
    G --> H{"Records found?"}
    H -- no --> Y["Stop: no test data, exit 2"]
    H -- yes --> I["Substitute path and body variables"]
    I --> J["Call Apex REST endpoint"]
    J --> K["Validate response against OpenAPI schema"]
    K --> L["Present report and set exit code"]
```

The engine emits a `run:start` event, one `phase:start` / `phase:success` or `phase:failure` pair per step, request and validation summaries, and finally a typed `RunOutcome`. Presenters consume those events:

- `ConsolePresenter` preserves the original plain-text and JSON output.
- `TuiPresenter` renders the interactive interface.
- Future presenters (JUnit, HTML, Slack) can subscribe to the same events without touching authentication, HTTP, OpenAPI or AJV code.

The interface never performs validation work itself. It only renders state derived from events and formats safe descriptions of values already produced by the validator.

---

## Example reports

### Interactive final report

```text
  VALIDATION RESULT

  ✗ CONTRACT VIOLATION

  Endpoint          POST /services/apexrest/contacts
  Method            POST
  HTTP Status       200 OK
  Response Time     142.00 ms
  Schema Check      FAILED

  CONTRACT VIOLATION
  1 endpoint checked · 1 schema violation

  VALIDATION ERRORS

  1. allowances[0].remainingAllowance
     Rule        type
     Expected    number
     Actual      string "42"
     Message     must be number
```

### Plain output (`--no-ui` or non-TTY)

```text
  ✗ FAIL
  Endpoint : GET /services/apexrest/contacts
  Status   : 200
  Time     : 142.38 ms
  1 validation error(s):
    • allowances -> 0 -> remainingAllowance: must be number
```

### JSON output (`--json`)

```json
{
  "spec_endpoint": "/services/apexrest/contacts",
  "endpoint_method": "POST",
  "response_code": 200,
  "response_time": 142.38,
  "isValid": false,
  "errors": [
    {
      "field": "allowances -> 0 -> remainingAllowance",
      "message": "must be number",
      "rule": "type",
      "expected": "number",
      "actual": "string \"42\""
    }
  ]
}
```

`actual` is optional and intentionally short. Objects and arrays are described by type rather than dumped, strings are length-limited, and control characters are removed. The original JSON shape remains valid for consumers that ignore the new optional field.

- `isValid: true` — the live response matches the contract.
- `isValid: false` — read the `errors` list, then update either the Apex code or the OpenAPI YAML before merging.

### Output modes

| Mode            | Selected when                                       | stdout                            | stderr                               |
| --------------- | --------------------------------------------------- | --------------------------------- | ------------------------------------ |
| Interactive TUI | TTY and no disabling condition                      | Live ANSI frames and final report | Fatal diagnostics only               |
| Plain text      | `--no-ui`, non-TTY, CI, dumb or colourless terminal | Final report                      | Fatal diagnostics; verbose notes     |
| JSON            | `--json`                                            | One JSON object and nothing else  | Fatal diagnostics; verbose notes     |
| JSON + verbose  | `--json --verbose`                                  | One JSON object and nothing else  | Verbose notes plus fatal diagnostics |

In JSON mode, verbose progress never goes to stdout, so the output can be piped directly into `jq` or another program.

---

## Exit codes

| Code | Meaning                                                                                                                |
| ---- | ---------------------------------------------------------------------------------------------------------------------- |
| `0`  | All contract checks passed.                                                                                            |
| `1`  | One or more response validation checks failed (the response does not match the OpenAPI schema).                        |
| `2`  | The tool could not run: invalid contract, bad configuration, authentication failure, no test data, or a network error. |

| Scenario                                      | Exit code |
| --------------------------------------------- | --------- |
| Invalid contract YAML                         | `2`       |
| Invalid contract configuration                | `2`       |
| OpenAPI specification cannot be loaded        | `2`       |
| Endpoint or method missing from OpenAPI       | `2`       |
| JWT authentication fails                      | `2`       |
| SOQL query returns no records                 | `2`       |
| Salesforce network request fails or times out | `2`       |
| Response body is not valid JSON               | `2`       |
| Response status code not documented in spec   | `1`       |
| Response body does not match OpenAPI schema   | `1`       |
| All checks pass                               | `0`       |

Cancellation with `Ctrl+C` follows the operating system's conventional signal status after the terminal is restored.

---

## Project structure

```text
src/
├── cli.ts                    # Entry point, flags and presenter selection
├── constants.ts              # Shared constants (ExitCode enum)
├── commands/
│   ├── validate.ts           # Validate: pipeline orchestration and event emission
│   └── generate.ts           # Generate: contract files from OpenAPI specs
├── config/
│   └── yaml-loader.ts        # Safe YAML file loading
├── auth/
│   └── jwt.ts                # JWT Bearer login, access token exchange
├── salesforce/
│   └── client.ts             # SOQL queries, substitution, Apex REST calls
├── spec/
│   └── loader.ts             # OpenAPI YAML loading and $ref resolution
├── validator/
│   └── schema.ts             # Route pre-check and response validation (AJV)
├── report/
│   ├── index.ts              # Report types and plain/JSON output
│   ├── describe.ts           # Safe actual-value descriptions
│   └── sanitize.ts           # Secret and control-character redaction
├── validation/
│   ├── events.ts             # Typed lifecycle events and pipeline phases
│   ├── outcome-summary.ts    # Counts terminal run outcomes for summaries
│   └── presenter.ts          # Presenter interface and plain presenter
└── tui/
    ├── index.ts              # Interactive presenter and lifecycle wiring
    ├── terminal.ts           # Mode detection, raw mode, signals, cleanup
    ├── renderer.ts           # Cursor-up live region
    ├── state.ts              # Pure UI state and reducer
    ├── theme.ts              # Adaptive palette and symbol sets
    ├── text.ts               # ANSI-aware width, wrapping and truncation
    ├── keyboard.ts           # Keypress decoding
    ├── inspector.ts          # Filterable validation-error browser
    ├── animations.ts         # 10 fps frame clock
    ├── layout.ts             # Shared layout primitives
    └── components/           # Header, contract, pipeline, progress, status
test/
├── salesforce-client.test.ts # SOQL, substitution and Apex REST
├── validator-schema.test.ts  # Route pre-check and response validation
├── report.test.ts            # Plain and JSON report output
├── validate-command.test.ts  # Full pipeline and exit-code integration
├── validate-events.test.ts   # Event order, presenter isolation, JSON cleanliness
├── tui-*.test.ts             # Text, theme, state, components, terminal, presenter
└── helpers/                  # Fake TTY streams and signal targets
```

| Module                          | Responsibility                                                       |
| ------------------------------- | -------------------------------------------------------------------- |
| `cli.ts`                        | Parses commands and flags, chooses the presenter, sets the exit code |
| `commands/validate.ts`          | Orchestrates one contract through the unchanged business pipeline    |
| `commands/generate.ts`          | Builds and writes contract files from OpenAPI specifications         |
| `contract/work-items.ts`        | Expands contracts into the work items a validation run executes      |
| `pipeline/steps/validate.ts`    | Pipeline steps used only by the validate command                     |
| `validation/outcome-summary.ts` | Counts terminal outcomes for the CLI summary                         |
| `auth/jwt.ts`                   | Signs the JWT and exchanges it for an access token                   |
| `salesforce/client.ts`          | SOQL, variable substitution and Apex REST HTTP calls                 |
| `spec/loader.ts`                | Resolves `$ref` links and returns a complete specification           |
| `validator/schema.ts`           | Route pre-check and AJV-based response validation                    |
| `validation/*`                  | Presentation-neutral lifecycle events and presenter contract         |
| `tui/*`                         | Terminal capability detection, rendering, input and cleanup          |

---

## Getting started

### Prerequisites

- **Node.js 22.19.0 or later** (see [Compatibility](#compatibility))
- A Salesforce sandbox or Developer org with an External Client App that has the JWT Bearer flow enabled
- An integration user with permission to run the SOQL queries and call the endpoints under test
- A private key and self-signed certificate for the JWT flow
- A UTF-8 terminal for Unicode symbols and spinner frames (otherwise use `--ascii`)

### Install dependencies

```bash
npm install
```

### Build

```bash
npm run build
```

### Set up authentication

Generate a key and certificate:

```bash
openssl genrsa -out server.key 2048
openssl req -new -x509 -key server.key -out server.crt -days 365 -subj "/CN=api-lens"
```

Create an External Client App in Salesforce Setup:

- Enable OAuth and add the `api` scope.
- Enable the JWT Bearer flow.
- Upload `server.crt`.
- Pre-authorize a dedicated integration user for the app.

Set environment variables (or add them to `.env`):

```bash
SF_CONSUMER_KEY=your-connected-app-consumer-key
SF_USERNAME=integration-user@your-org.com
SF_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----
...
-----END RSA PRIVATE KEY-----"
SF_LOGIN_URL=https://test.salesforce.com   # sandbox; use https://login.salesforce.com for production
SF_API_VERSION=61.0
```

> **Never commit credentials to the repository.** Use environment variables or your CI secret store.

---

## Configuration

`api-lens` reads `api-lens.config.yaml`, `.yml`, or `.json`, then `config.yaml` in the current directory. Named files are searched upward to the repository root. Pass `--config <path>` or `API_LENS_CONFIG` to select a file. `--profile <name>` / `API_LENS_PROFILE` overlays a named profile. Precedence is schema defaults, file, profile, environment, then CLI flags. Run `api-lens config show` to inspect effective settings and `api-lens config validate [path]` to validate a config.

| Environment variable            | Setting                               |
| ------------------------------- | ------------------------------------- |
| `SF_LOGIN_URL`                  | `org.loginUrl`                        |
| `SF_API_VERSION`                | `org.apiVersion` (defaults to `61.0`) |
| `API_LENS_AUTH`                 | `org.auth` (`jwt` or `sf-cli`)        |
| `API_LENS_CONTRACT_SOURCE`      | `contracts.source` (comma separated)  |
| `API_LENS_METRICS`              | `metrics.enabled`                     |
| `API_LENS_SOQL_DETAILS`         | `metrics.soqlDetails`                 |
| `SF_TARGET_ORG`                 | `metrics.sfCli.targetOrg`             |
| `API_LENS_FORMAT`               | `output.format`                       |
| `API_LENS_VERBOSE`              | `output.verbose`                      |
| `API_LENS_REPORT_FILE`          | `output.reportFile`                   |
| `API_LENS_MARKDOWN_REPORT_FILE` | `output.markdownReportFile`           |

Credential variables `SF_CONSUMER_KEY`, `SF_USERNAME`, and `SF_PRIVATE_KEY` remain environment-only. `NO_COLOR`, `CI`, `FORCE_COLOR`, and `API_LENS_ASCII` control terminal behavior.

Config fields and defaults are defined by [`config.yaml`](./config.yaml) and [`api-lens.schema.json`](./api-lens.schema.json). Use `npm run schema` to regenerate the JSON Schema. `org.allowProduction` defaults to false and blocks production orgs. Write methods and extra response fields are disabled by default. Fixture queries must include `LIMIT` by default.

The `org` section controls `loginUrl`, `auth` (`jwt` or `sf-cli`), `apiVersion`, `timeoutMs`, and `allowProduction`. `contracts` controls `source`, `root`, `include`, and `exclude`; `generate` configures contract generation from OpenAPI specs; `testCases` configures Salesforce-hosted test cases; `run` controls `failFast`, `concurrency`, `retries`, and `repeat`. `validation` controls expected status, extra fields, request-body checking, circular `$ref` handling, and warning promotion. `thresholds.responseTimeMs` accepts `warn` and `fail`. `fixtures` controls `onEmpty` and `requireLimit`; `safety` controls write methods and field redaction. `output` controls `format` (`auto`, `table`, `json`, `junit`, `markdown`), UI, animation, color, ASCII, inspection, verbosity, and `reportFile`. Profiles may override sections; contract files may override expected status, response validation, and response-time thresholds. Metrics are configured globally or in profiles, never per contract.

CLI overrides include `--format`, `--json`, `--verbose`, `--no-ui`, `--no-animation`, `--no-color`, `--ascii`, `--inspect`, `--metrics`, `--no-metrics`, `--soql-details`, `--source`, `--config`, and `--profile`. `generate` takes `--spec`, `--out`, `--overwrite`, `--dry-run`, `--config`, and `--profile`. Explicit contract paths take precedence over discovery patterns. JSON/JUnit is emitted on stdout unless `reportFile` is configured. JUnit reports are written as XML, Markdown reports as Markdown, and other report files as JSON. Set `output.markdownReportFile` to choose the Markdown export path and filename. When Markdown is selected without `markdownReportFile`, a unique filename such as `reports/api-lens-report_2026-11-30_12-30-45-123_v0.1.0_1234.md` is generated.

### Contract sources

`contracts.source` selects where contracts come from: `files` (default), `generate` or `salesforce`, or a list such as `[files, salesforce]`. It is always normalised to a list. Override it with `--source <name>` (repeatable or comma separated) or `API_LENS_CONTRACT_SOURCE`; `config show` reports a flag as `cli-flag` provenance. `files` and `generate` run today; selecting `salesforce` stops with a "not implemented yet" tool error (exit `2`). With `generate`, `validate` builds contracts in memory from the OpenAPI specs in `generate.specs` and runs them next to any file contracts (explicit contract paths always run). Contract ids must be unique across sources; a duplicate is an error. Spec operations that could not get a contract (for example a path parameter with no `fixtureDefaults` entry) are listed as warnings with a `Coverage:` line, and with `--json` or a JSON `reportFile` the output becomes `{ "coverage": { "total", "tested", "untested": [{ "operation", "reason" }] }, "outcomes": [...] }`. Set `validation.failOnUntested: true` to exit `1` when any operation is untested.

The `generate` section (`specs`, `outDir`, `overwrite`, `methods`, `include`, `exclude`, `fixtureDefaults`, `bodyFrom`, `bodyBindings`, `onMissing`) is validated now: `generate.specs` is required when `contracts.source` includes `generate`; it takes OpenAPI files, directories (searched recursively; non-OpenAPI files such as contract files are skipped) or globs, so one run can cover every API in a folder, write methods in `generate.methods` need `safety.allowWriteMethods: true`, and each `fixtureDefaults` query must be a single `SELECT` (with `LIMIT` while `fixtures.requireLimit` is true). A run logs in to Salesforce once and shares that session across all contracts and cases; an expired session (HTTP 401) is refreshed once and the call retried.

The `testCases` section describes where Salesforce-hosted test cases are read from (`provider`: `custom-metadata`, `custom-setting` or `soql`; `object`, `query`, `where`, `orderBy`, `limit`, the `fields` column map, `onInvalidRow`, `onEmpty`, `saveTo`). It is validated now but not used until the `salesforce` source exists: `object` must end in `__mdt` (custom metadata) or `__c` (custom setting), provider `soql` requires a single-`SELECT` `query` (and `query` is rejected for other providers), `limit` is 1-5000, every `fields` value must be a field API name or `Relationship.Field` path, and `where`/`orderBy` must not contain `;`.

### Generating contracts

`api-lens generate` writes contract files from OpenAPI specifications without connecting to Salesforce:

```bash
api-lens generate --spec src/salesforce --out contracts/generated
api-lens generate --dry-run          # print what would be written
api-lens generate --overwrite        # replace files from an earlier run
```

`--spec` (repeatable) and `generate.specs` accept OpenAPI files, directories (searched recursively; files without an `openapi`/`swagger` key are skipped) or globs. Each operation that matches `generate.methods`, `include` and `exclude` becomes one `<id>.contract.yaml` file, or one file per request body example when the spec has an `examples` map. Files start with a `# generated by api-lens` header and refer to the spec relative to the working directory. Existing files are never replaced unless `generate.overwrite` or `--overwrite` is set; output paths cannot leave `outDir`, and symbolic links are never followed. When several specs are found, each spec gets its own sub-folder so equal operation ids cannot collide. The command prints a table of `created`, `skipped-existing`, `untested` (with the reason) and `not-a-spec` rows and exits `0`; configuration, spec or output-path errors exit `2`. To run generated contracts without writing files, use `--source generate` with `validate`.

### Metrics

Metrics are off by default. Set `metrics.enabled: true` or pass `--metrics`; `--no-metrics` explicitly disables them and overrides file, profile, and environment settings. `API_LENS_METRICS` is the environment equivalent. `config show` reports an explicitly typed metrics flag as `cli-flag` provenance.

```yaml
org:
  auth: jwt # jwt (default) or sf-cli

metrics:
  enabled: true
  source: sf-cli
  required: false # true makes unavailable metrics a tool error (exit 2)
  warnAtPercent: 80 # governor usage warning point, from 1 through 100
  waitMs: 15000
  deleteLogs: false
  sfCli:
    command: sf # executable or absolute path
    session: bridge # bridge (default) or target-org
    targetOrg: null # alias/username for target-org or org.auth: sf-cli
    allowUserMismatch: false
  thresholds:
    cpuTimeMs: { warn: 5000, fail: 9000 }
    soqlQueries: { warn: 50, fail: 90 }
    heapBytes: {}
```

With `org.auth: jwt` and the default `session: bridge`, api-lens creates a private temporary Salesforce CLI data directory and imports its short-lived API token there. It passes the token using `SFDX_ACCESS_TOKEN`, which the installed CLI implementation accepts; current CLI help documents the synonymous `SF_ACCESS_TOKEN`. The token is never an argument or file. The directory is removed after the run and on SIGINT/SIGTERM. With `session: target-org`, api-lens compares the CLI org ID and username with the JWT session. A mismatch stops the run unless `allowUserMismatch: true`, which marks attribution as best-effort and emits a warning. With `org.auth: sf-cli`, api-lens uses the already authorized `SF_TARGET_ORG` and does not require the JWT credential variables. Salesforce CLI **2.136.8 or newer** is required when metrics, verbose SOQL tracing, or `sf-cli` authentication is used; this version introduced the supported `org auth show-access-token` command used because recent CLI versions redact tokens from `org display` output.

Collected metrics include Apex server duration, CPU time, SOQL and DML counts, heap, callouts, and API usage from the endpoint response's `Sforce-Limit-Info` header. API usage is the organization-wide used/limit snapshot returned with the tested endpoint response, not a per-request count. The JSON report adds an optional `metrics` object after `warnings`; its stable keys are `status`, `reason`/`attribution`, `serverDurationMs`, `limits`, `apiRequests`, and `logId`. In verbose mode, the report also adds a top-level `soqlExecutions` array. Limit entries use `used`, `limit`, and `percent`; no percentage is emitted unless Salesforce supplied a limit. JUnit exposes values as testcase properties and writes metrics warnings to `<system-out>`. Markdown includes CPU, SOQL, DML, and heap columns when metrics exist. Machine-readable stdout remains a single JSON or JUnit document.

`--verbose` or `output.verbose: true` only displays details already collected. Fixture SOQL is known from the existing fixture request and can be shown with its client-observed round-trip time. Apex-side SOQL requires a separate opt-in: set `metrics.soqlDetails: true`, `API_LENS_SOQL_DETAILS=true`, or pass `--soql-details`. This enables a short Apex debug trace and requires Salesforce CLI access; failure to collect SOQL details is soft when `metrics.enabled` is false. api-lens raises only the debug log's Database category to INFO to capture SOQL events. Query text is included in verbose reports, with values redacted for fields in `safety.redact` and credential patterns scrubbed. Salesforce retains the Apex log unless `metrics.deleteLogs: true`; that log can contain the original query literals even though api-lens redacts them in reports.

Metrics failures are warnings unless `metrics.required: true`. They do not alter contract pass/fail by themselves. `metrics.thresholds` adds threshold-category warnings or failures and follows the existing `failOn` rules; `warnAtPercent` is a warning threshold. With `run.concurrency > 1`, attribution can be less reliable, so api-lens serializes the metrics trace/log lookup per user and marks collection as best-effort. Retry and repeat runs can also create multiple matching logs; ambiguous matches are reported unavailable instead of guessed.

The metrics path uses Tooling API access to query/create/delete `DebugLevel` and `TraceFlag` records and query/read Apex logs. It never edits a TraceFlag it did not create; it only reuses an active flag whose existing debug level and log type already meet the collection requirements. Salesforce Help lists **API Enabled** for CLI Tooling API use and **View All Data** for viewing, retaining, or deleting debug logs. The connected user therefore needs API access plus the necessary Tooling API object permissions for trace/debug records. See Salesforce's [Tooling API TraceFlag reference](https://developer.salesforce.com/docs/platform/api-tooling/references/tooling-objects/tooling-traceflag.html) and [debug log permission guidance](https://help.salesforce.com/s/articleView?id=code_monitoring_debug_logs.htm&language=en_US&type=5). In a connected-org validation, this workspace successfully queried ApexLog records and retrieved an Apex log; no permission-denied error was observed.

Use a named profile to write a Markdown report to a stable, custom path:

```bash
node dist/cli.js validate --profile markdown
```

The included `markdown` profile writes `reports/api-lens-validation.md`; change its `output.markdownReportFile` value in `config.yaml` to customize the filename. In GitHub Actions, append the generated file to `$GITHUB_STEP_SUMMARY` to display it on the workflow run page, and upload it as an artifact if it should be downloadable.

Exit codes: `0` pass or skip, `1` contract validation failure, `2` tool/config/auth/network error. The default status diagnostic is `Expected a 2xx status, got N`.

## Defining a contract

Create a contract YAML file next to the OpenAPI spec. The contract describes what to call and how to get test data.

### GET request (no body)

```yaml
# contacts.v1.get.contract.yaml
spec: contacts.v1.api.yaml
endpoint: /services/apexrest/contacts/{contactId}
method: GET

fixtures:
  contactId:
    soql: 'SELECT Id FROM Contact WHERE IsActive__c = true LIMIT 1'
    field: Id
```

### POST request with a JSON body

```yaml
# contacts.v1.contract.yaml
spec: contacts.v1.api.yaml
endpoint: /services/apexrest/contacts
method: POST

fixtures:
  contactId:
    soql: 'SELECT Id FROM Contact LIMIT 1'
    field: Id

body:
  id: '{contactId}' # replaced with the SOQL result at runtime
  firstName: 'Arvind'
  lastName: 'Sharma'
  email: 'arvind.sharma@test.com'
  phone: '9999999999'
```

**Fixture substitution in body fields:**

- Wrap a fixture name in `{braces}` in any string body field.
- The value is substituted at runtime before the request is sent.
- Literal strings with no braces are passed through unchanged.
- Numbers and booleans are passed through unchanged.
- Nested objects and arrays are supported.

**Contract fields:**

| Field      | Required | Description                                                      |
| ---------- | -------- | ---------------------------------------------------------------- |
| `spec`     | ✓        | Path to the OpenAPI YAML specification file                      |
| `endpoint` | ✓        | Apex REST endpoint path, with optional `{placeholder}` variables |
| `method`   | ✓        | HTTP method: `GET`, `POST`, `PUT`, or `DELETE`                   |
| `fixtures` | —        | Map of variable names to SOQL queries; defaults to empty         |
| `body`     | —        | JSON request body object; only used for POST/PUT                 |

---

## Table-driven tests

A contract can expand a template `body` across many inputs using `table`. Each row becomes its own test case, replacing `${column}` placeholders in `body` while leaving `{fixture}` SOQL placeholders untouched (use `$${` to emit a literal `${`).

If a contract has both `cases` and `table`, each explicit case is expanded once per row as well. Placeholders in an explicit case's `body`, in the inherited base `body`, and in `patch.set` values are filled from the row. A single-row table keeps the case name; with multiple rows the name becomes `<case> [<row>]`.

Special column names:

- `name` — case name used in reports and `--case` filters (defaults to `row N`).
- `expectedStatus` — per-row expected HTTP status code.
- `tags` — comma-separated tags used by `--tag` filters.

### Inline YAML table

```yaml
spec: contacts.v1.api.yaml
endpoint: /services/apexrest/contacts
method: POST

body:
  firstName: '${firstName}'
  lastName: 'Sharma'
  email: '${email}'

table:
  columns: [name, firstName, email, expectedStatus, tags]
  rows:
    - [valid contact, Arvind, arvind@test.com, 200, 'smoke,positive']
    - [invalid email, Arvind, not-an-email, 400, negative]
```

### CSV-backed table (`table.file`)

You can also store rows in an RFC 4180 CSV file via `table.file`, resolved relative to the contract file (must remain inside the contract's directory tree, up to 1 MB and 1,000 rows):

```yaml
spec: contacts.v1.api.yaml
endpoint: /services/apexrest/contacts
method: POST

body:
  firstName: '${firstName}'
  age: '${age}'
  active: '${active}'
  note: '${note}'

table:
  file: data/contacts.csv
```

`data/contacts.csv`:

```csv
name,firstName,age:number,active:boolean,note:string,expectedStatus,tags
valid contact,Arvind,30,true,12345,200,"smoke,positive"
missing age,"Priya, Jr.",,false,"Line 1
Line 2",400,negative
```

- The first row provides the column headers (if `columns` is also set in YAML, it must match the CSV header exactly).
- Untyped columns and `:string` columns stay strings; `expectedStatus`, `:number`, and `:boolean` convert cells to numbers, booleans, or `null` (when empty or `null`).

---

## OpenAPI specification requirements

- OpenAPI version **3.0.x**
- The endpoint path must appear exactly as written in the contract's `endpoint` field.
- The HTTP method must be documented under the path.
- Response schemas are matched by HTTP status code string key (for example `"200"` or `"400"`).
- Schemas without a `content` / `application/json` / `schema` entry are treated as "any response is valid".
- `nullable: true` on a property is normalised to `type: ["T", "null"]` before validation.
- Fully-resolved `$ref` links are supported (handled by `@apidevtools/swagger-parser`).

---

## CLI usage

```bash
# Run with tsx (development)
npx tsx src/cli.ts validate path/to/contract.yaml

# Run after building
node dist/cli.js validate path/to/contract.yaml

# Explicit modes
node dist/cli.js validate path/to/contract.yaml --no-ui
node dist/cli.js validate path/to/contract.yaml --json
node dist/cli.js validate path/to/contract.yaml --inspect
node dist/cli.js validate path/to/contract.yaml --no-animation --ascii
```

**Options:**

| Flag             | Description                                                          |
| ---------------- | -------------------------------------------------------------------- |
| `-v, --verbose`  | Print each pipeline step and full request details                    |
| `--json`         | Output the report as one machine-readable JSON object                |
| `--no-ui`        | Disable the interactive terminal interface                           |
| `--no-animation` | Disable the spinner and startup reveal                               |
| `--no-color`     | Disable ANSI colours (this also selects the plain presenter)         |
| `--ascii`        | Use ASCII symbols instead of Unicode                                 |
| `--inspect`      | Browse validation errors interactively after a failed response check |
| `-V, --version`  | Print the version number                                             |
| `-h, --help`     | Display help                                                         |

---

## CI behaviour

`CI=true` disables the interactive interface automatically, so pipelines never receive cursor-control or spinner sequences. The plain presenter is used unless `--json` is passed. Exit codes are stable and do not depend on the output mode.

Example GitHub Actions step:

```yaml
- name: Validate Salesforce contract
  env:
    SF_CONSUMER_KEY: ${{ secrets.SF_CONSUMER_KEY }}
    SF_USERNAME: ${{ secrets.SF_USERNAME }}
    SF_PRIVATE_KEY: ${{ secrets.SF_PRIVATE_KEY }}
    SF_LOGIN_URL: https://test.salesforce.com
    SF_API_VERSION: '61.0'
  run: npm run build && node dist/cli.js validate contracts/contacts.v1.contract.yaml --json
```

For human-readable diagnostics in CI logs, omit `--json`. For machine consumption, keep `--json` and parse stdout only; diagnostics are written to stderr.

---

## Running tests

```bash
# Run all tests once
npm test

# Watch mode
npm run test:watch

# Type-check source files
npm run typecheck

# Check formatting
npm run format:check
```

Tests are written with [Vitest](https://vitest.dev/) and do not require a real Salesforce org or a real TTY. Network calls are mocked, and the TUI tests inject fake streams and fake signal emitters. They cover text measurement, colour detection, state transitions, component layout, terminal cleanup, presenter lifecycle, inspection mode, event ordering and JSON stdout cleanliness.

---

## Development

```bash
# Install dependencies
npm install

# Start in watch mode (tsx)
npm run dev

# Type-check
npm run typecheck

# Build
npm run build

# Format
npm run format
```

The project currently has no lockfile checked in. `npm install` resolves the dependency ranges in `package.json`.

---

## Dependencies

No dependencies were added for the interface. It is built with Node.js standard APIs (`node:readline`, `process.stdout.columns`, `process.stdout.rows`) and ANSI escape sequences.

| Package                       | Purpose                                                |
| ----------------------------- | ------------------------------------------------------ |
| `@apidevtools/swagger-parser` | Loads OpenAPI YAML and resolves all `$ref` links       |
| `ajv` + `ajv-formats`         | Validates response bodies against JSON Schema          |
| `jose`                        | Signs the JWT for the Salesforce OAuth JWT Bearer flow |
| `zod`                         | Runtime validation of contract files and API responses |
| `yaml`                        | Safe YAML parsing                                      |
| `commander`                   | Command and flag parsing                               |
| `dotenv`                      | Loads `.env` files for local development               |
| `node-fetch`                  | HTTP requests to Salesforce                            |

---

## Compatibility

| Area           | Behaviour                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Node.js        | `>=22.19.0` declared in `engines.node`                                                                                            |
| Why that floor | `@apidevtools/swagger-parser@13` requires Node `>=22.19.0`; Commander 15 requires `>=22.12.0`                                     |
| Verified with  | Node 22.19.0, 24.19.0 and 26.13.0 (type-check, tests and build)                                                                   |
| Module system  | ESM (`"type": "module"`), built with `module: nodenext`                                                                           |
| TypeScript     | Uses the repository's existing strict settings (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`) |
| Runtime APIs   | Standard Node.js only; no Bun APIs, native FFI or experimental flags                                                              |
| TUI technology | `node:readline`, ANSI escapes and standard timers; no OpenTUI, React or Ink                                                       |
| Windows        | ANSI output works on modern Windows terminals; use `--ascii` if Unicode is unavailable                                            |
| CI             | `CI=true`, `NO_COLOR` and non-TTY streams automatically select non-interactive output                                             |

The engine, authentication, HTTP, OpenAPI loading, AJV validation and fixture handling were not moved or rewritten. Their public behaviour, messages where tests depend on them, and exit codes are preserved.

---

## Design notes

- **Presentation is replaceable.** Validation emits events; presenters render them. Rendering failures cannot abort validation or change the result.
- **Write methods are gated.** POST, PUT, and DELETE contracts are refused unless `safety.allowWriteMethods: true`; production and Developer Edition orgs are refused unless `org.allowProduction: true`.
- **No stored secrets.** A fresh access token is requested on every run and never written to disk. Keys stay in your secret store.
- **Untrusted text is sanitised.** API messages and AJV strings have control characters stripped before display; diagnostics redact common token and credential patterns.
- **OpenAPI 3.0.** The validator normalises `nullable` and uses AJV with `strict: false`.
- **HTTP errors are preserved.** 4xx and 5xx responses from the Apex endpoint are captured and validated against the spec; they are not thrown as network errors.
- **Circular references.** `$ref` loops in the OpenAPI spec are reported by `@apidevtools/swagger-parser`, not silently dropped.
- **No alternate screen.** The final frame and report remain in scrollback after the process exits.
- **No invented metrics.** Durations come from `performance.now()`; the UI does not display a percentage when the work is not measurable.

---

## Known limitations

- Only `application/json` response bodies are validated. Other content types (XML, plain text) are treated as valid when the spec does not require JSON.
- Only the first SOQL record is used for each fixture. Pagination is not supported.
- The error inspector is terminal-only and keyboard-only; it is unavailable with `--no-ui`, `--json`, or non-TTY streams.
- `NO_COLOR` and `--no-color` disable the interactive interface as well as colour, matching the safe non-interactive rule.
- The interface does not use mouse input, alternate-screen panes, or a persistent history view.
- The repository's ESLint configuration is currently blocked by an upstream incompatibility between TypeScript 7 and `typescript-eslint` 8. `npm run typecheck`, `npm test`, `npm run build` and `npm run format:check` are the supported verification commands.
- The Apex log profiling workflow described in earlier versions of this README has been removed from scope; it has not been implemented.

---

## Roadmap

1. **Core validator** ✓ — `validate` command, JWT login, SOQL fixtures, schema validation, reports, exit codes, test suite.
2. **Interactive interface** ✓ — live pipeline, status footer, error inspector, ASCII mode and terminal cleanup.
3. **Targeted CI triggers** — Run only the tests for endpoints changed in a pull request.
4. **Spec generator** — Generate OpenAPI documents from `@RestResource` Apex classes.
5. **Breaking-change detection** — Compare generated specs against committed ones.
6. **Scheduled monitoring** — Run contract checks on a schedule and alert on drift.
