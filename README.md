# Swagger Validation Pipeline for Salesforce Apex REST

A TypeScript command-line tool that checks whether live Salesforce Apex REST endpoints still behave the way their OpenAPI (Swagger) specification says they do, and fails your CI pipeline when they don't.

> **Status: in development.** The behaviour described here comes from a Python proof of concept and is being rebuilt in TypeScript. Command names, flags and file formats below are the planned design and may change. `sfcontract` is a working name for the CLI.

---

## What is this tool?

Salesforce developers often change Apex REST endpoints: a field is renamed, a required property is removed, a number becomes text. Systems that depend on those endpoints then break, and the problem is usually found late, in testing or production.

This tool catches that kind of drift early. For each endpoint it:

1. Reads the OpenAPI specification stored in your repository.
2. Logs in to Salesforce and fetches real test records with SOQL.
3. Calls the live Apex REST endpoint.
4. Compares the real response with the schema in the specification.
5. Prints a report that shows exactly which fields failed and why, and exits with a code your pipeline can act on.

The OpenAPI file in the repository is the **single source of truth**. If the live endpoint disagrees with it, you either fix the Apex code or update the specification, before the change is merged.

### What it is not

Salesforce and other tools can generate or lint OpenAPI documents. This tool does something different: it **tests live behaviour** against a contract. It complements spec generators and linters rather than replacing them.

---

## Features

| Feature                             | What it does                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Modular specs**                   | Reads OpenAPI YAML that uses `$ref` to share headers and response definitions across files and folders.                                      |
| **Route pre-check**                 | Confirms the path, HTTP method and expected response code are documented in the spec. If not, it stops with an error and makes no HTTP call. |
| **Dynamic test data**               | Fetches real record IDs from the target org with SOQL, so tests never rely on hard-coded IDs.                                                |
| **Path variable binding**           | Replaces placeholders such as `{accountId}` in a path with the IDs fetched from Salesforce.                                                  |
| **Live endpoint calls**             | Calls the Apex REST endpoint under `/services/apexrest` and records the status code and response time.                                       |
| **Schema validation**               | Checks the response body against the schema for the returned status code.                                                                    |
| **Precise error reports**           | Lists every violation with the field path, a message, the failed rule and the expected type.                                                 |
| **CI-friendly exit codes**          | Returns a non-zero exit code when a contract check fails, so the pipeline step fails.                                                        |
| **JSON and readable output**        | Prints a readable summary for people and a JSON report for machines.                                                                         |
| **Secure, non-interactive login**   | Authenticates with the OAuth JWT Bearer flow, so no password or long-lived token is stored.                                                  |
| **Apex log profiling (diagnostic)** | When an endpoint is slow, a workflow turns Salesforce debug logs into a call tree and performance profile.                                   |

---

## How it works

```mermaid
flowchart TD
    A["sfcontract validate"] --> B["Load test definition<br/>and OpenAPI spec"]
    B --> C{"Path, method and<br/>response code in spec?"}
    C -- no --> X["Stop: route not documented<br/>no HTTP call made"]
    C -- yes --> D["Log in to Salesforce<br/>JWT Bearer flow"]
    D --> E["Fetch real records<br/>via SOQL"]
    E --> F{"Test records found?"}
    F -- no --> Y["Stop: no test data found"]
    F -- yes --> G["Substitute path variables<br/>call Apex REST endpoint"]
    G --> H["Validate response<br/>against JSON Schema"]
    H --> I["Print report<br/>set exit code"]
```

**Step by step**

1. **Load.** The CLI reads a test definition for the endpoint and the OpenAPI file it points to. All `$ref` links are resolved into one complete specification.
2. **Pre-check.** It confirms the path, method and response code exist in the spec.
3. **Authenticate.** It signs a short-lived JWT with your private key and exchanges it for an access token and the org's instance URL.
4. **Fetch test data.** It runs your SOQL queries for real record IDs. If a query returns nothing, it stops with a clear message.
5. **Call the endpoint.** It fills in path variables, calls the endpoint and measures latency.
6. **Validate.** It picks the schema for the returned status code and checks the response body against it.
7. **Report.** It prints the result and sets the exit code.

### Example report

```json
{
  "spec_endpoint": "/user/v1/{sqhId}/allowance",
  "endpoint_method": "GET",
  "response_code": 200,
  "response_time": 142.38,
  "isValid": false,
  "errors": [
    {
      "field": "allowances -> 0 -> remainingAllowance",
      "message": "'five' is not of type 'number'",
      "rule": "type",
      "expected": "number"
    }
  ]
}
```

- `isValid: true` means the live response matches the contract.
- `isValid: false` means you should read the `errors` list, then update either the Apex code or the OpenAPI YAML so they agree before merging.

### Exit codes

| Code | Meaning                                                                                    |
| ---- | ------------------------------------------------------------------------------------------ |
| `0`  | Every check passed.                                                                        |
| `1`  | One or more contract checks failed.                                                        |
| `2`  | The tool could not run: bad configuration, login failure, no test data or a network error. |

---

## Project structure

```text
src/
├── cli.ts                    # Entry point, command and flag parsing
├── commands/
│   └── validate.ts           # The validate command
├── config/                   # Config loading and validation
├── auth/
│   └── jwt.ts                # JWT Bearer login, access token handling
├── salesforce/
│   └── client.ts             # SOQL queries, path variables, endpoint calls
├── spec/
│   └── loader.ts             # YAML loading and $ref resolution
├── validator/
│   └── schema.ts             # Route pre-check and response validation
└── report/                   # Console and JSON report output
test/                         # Unit and CLI tests
package.json
tsconfig.json
```

| Module                 | Responsibility                                                               |
| ---------------------- | ---------------------------------------------------------------------------- |
| `cli.ts`               | Parses commands and flags, sets the exit code.                               |
| `commands/validate.ts` | Runs the full flow for one or more test definitions.                         |
| `auth/jwt.ts`          | Signs the JWT and gets a fresh access token on each run.                     |
| `salesforce/client.ts` | Runs SOQL, fills in path variables and sends HTTP requests.                  |
| `spec/loader.ts`       | Resolves `$ref` links across folders and returns one unrolled specification. |
| `validator/schema.ts`  | Checks the route in the spec, then validates responses.                      |
| `report/`              | Builds the readable and JSON reports.                                        |

### Repository layout for your specs and tests

Specs and test definitions live next to each endpoint, so a developer can validate one endpoint without running unrelated suites:

```text
common/
├── headers.v1.yaml
└── responses.v1.yaml
salesforce/
└── allowances/
    ├── allowances.v1.api.yaml          # OpenAPI spec
    └── allowances.v1.contract.yaml     # Test definition: SOQL, path variables, endpoint
```

Benefits:

- **Isolated testing.** Change one Apex controller, then validate only its endpoint.
- **Targeted CI.** A pipeline can look at the changed paths in a pull request and run only the matching tests.
- **Simple test data.** SOQL queries and path variables sit beside the spec instead of in global config.

---

## Getting started

### Prerequisites

- Node.js (current LTS version) and npm
- A Salesforce sandbox with an External Client App that has the JWT Bearer flow enabled, and an integration user that can run the SOQL queries and call the endpoints under test
- A private key and certificate pair for the login (see below)

### Install

```bash
npm install -g sfcontract
# or run without installing
npx sfcontract --help
```

### Set up authentication

1. **Generate a key and certificate:**

   ```bash
   openssl genrsa -out server.key 2048
   openssl req -new -x509 -key server.key -out server.crt -days 365 -subj "/CN=sfcontract"
   ```

2. **Create an External Client App** in Salesforce Setup: enable OAuth, add the `api` scope, tick **Enable JWT Bearer Flow**, and upload `server.crt`.
3. **Pre-authorize** a dedicated integration user for the app with the minimum permissions needed.
4. **Provide these values** to the CLI through environment variables or your CI secret store, never in the repository:
   - the app's Consumer Key
   - the integration user's username
   - the private key (`server.key`) as a file path or contents
   - the login URL (sandbox: `https://test.salesforce.com`, or your My Domain URL)

The certificate expires after the number of days you set. Generate a new pair and upload it before then.

### Describe an endpoint test

Create a test definition next to the spec (planned format):

```yaml
# salesforce/account/account.v1.contract.yaml
spec: salesforce/account/account.v1.api.yaml
endpoint: /account/v1/{accountId}/payment
method: GET
fixtures:
  accountId:
    soql: "SELECT Id FROM Account WHERE Type = 'Customer' LIMIT 1"
    field: Id
```

### Run it

```bash
sfcontract validate salesforce/account/account.v1.contract.yaml
```

In CI, the step fails automatically when the exit code is not `0`.

---

## Diagnosing slow endpoints: Apex log profiling

When contract testing shows high latency, use this separate diagnostic workflow to see where the time goes.

**Prerequisites:** the Salesforce CLI (`sf`) and the Node.js package `apex-log-parser`.

```bash
npm install -g apex-log-parser
```

1. **Stream debug logs** from the connected org:

   ```bash
   sf apex tail log --color --debug-level "SFDC_DevConsole"
   ```

2. **Find the latest log ID.** List recent logs as JSON and take the `Id` of the first item in `result`:

   ```bash
   sf apex list log --json
   ```

3. **Download and parse the log** into a call tree:

   ```bash
   sf apex get log --log-id <Log-Id> | apex-log-parser --include-tree > output.json
   ```

4. **Render the profile.** Pass `output.json` to `visualize.js` to get a flamegraph-style view of:
   - **Cumulative method latency:** methods that use a disproportionate share of time.
   - **SOQL query performance:** queries inside loops or slow queries from missing indexes.
   - **CPU vs database time:** how much of the response time goes to Apex code and how much to database waits.

---

## Design notes

- **Read-only by default.** Validation should only call endpoints that read data. Use a sandbox, not production.
- **No stored secrets.** A fresh access token is requested on every run and never written to disk. Keys stay in your secret store.
- **OpenAPI 3.0.** Salesforce agent actions use OpenAPI 3.0.0. OpenAPI 3.0 schemas differ slightly from plain JSON Schema (for example `nullable`), so the validator converts the schema dialect before checking responses.
- **Circular references.** `$ref` loops are reported as warnings, not silently dropped, so nothing disappears from validation unnoticed.
- **Clear failures.** Missing test data, an undocumented route and a failed login each produce a specific message and exit code `2`, not a stack trace.

### Main libraries

| Package                             | Purpose                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `ajv` and `ajv-formats`             | Validates responses against JSON Schema                                  |
| `@apidevtools/swagger-parser`       | Loads the OpenAPI file, resolves `$ref` links and checks the spec itself |
| `yaml`                              | Parses YAML safely                                                       |
| `jose`                              | Signs the JWT for the login                                              |
| Node's built-in `fetch`             | Calls the Salesforce REST API                                            |
| `commander` (or Node's `parseArgs`) | Command and flag parsing                                                 |
| `vitest`                            | Tests                                                                    |

---

## End goal

Make Apex REST contracts **enforceable automatically**, so that no API change reaches production unless the live endpoint still matches its published OpenAPI specification.

In practice, that means a tool that:

- runs on every pull request in CI and **fails the build** when an endpoint drifts from its contract,
- tests only the endpoints affected by a change,
- gives developers readable, field-level reports,
- works against sandboxes with minimal, non-interactive credentials,
- and installs with one command on any machine that has Node.js.

### Roadmap

1. **Core validator.** The `validate` command, JWT login, SOQL fixtures, schema checks, reports and exit codes, with a test suite.
2. **Targeted CI triggers.** Run only the tests for endpoints changed in a pull request, with a ready-made GitHub Actions example.
3. **Spec generator.** Generate OpenAPI documents from `@RestResource` Apex classes using a real Apex parser, so specs are reproducible and diffable.
4. **Breaking-change detection.** Compare generated specs against committed ones and flag removed fields, type changes and newly required fields.
5. **Unified log profiler.** Replace the `sf` + `apex-log-parser` + `visualize.js` chain with one integrated profiling command.
6. **Optional scheduled monitoring.** Run read-only contract checks against sandboxes on a schedule and alert on drift.
7. **Optional AI explanations.** A flag that explains drift and suggests fixes using a local or hosted model, off by default.
8. **Distribution.** Publish to npm, and explore a listing in the Salesforce partner marketplace.
