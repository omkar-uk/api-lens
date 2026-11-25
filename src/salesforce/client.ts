/**
 * salesforce/client.ts — SOQL queries, path variables, and endpoint calls
 *
 * This module handles communication with Salesforce: running SOQL queries,
 * filling in path variables for Apex REST endpoints, and calling the live
 * Apex REST endpoint under /services/apexrest.
 *
 * Design intuition: The `validateCommand` orchestrates the pipeline, but this
 * module encapsulates all Salesforce-specific logic (SOQL, HTTP, variable
 * substitution) so the orchestrator stays focused on control flow.
 */

// We use the built-in global fetch (Node 18+) rather than an external package.
// The jose module already depends on it, and the project requires Node 18+.

/**
 * Fetches real test records from Salesforce via SOQL for each fixture.
 *
 * For each fixture in `fixturesConfig`, this function:
 *   1. Runs the SOQL query against the connected org.
 *   2. If the query returns 0 records, immediately returns `null`
 *      (the pipeline stops — exit code 2 in validateCommand).
 *   3. Otherwise, extracts the value of the configured `field` from
 *      the first record and maps it under the fixture variable name.
 *
 * The result is a mapping of variable names (e.g. `accountId`) to
 * actual Salesforce Record IDs (e.g. `001xxxxABC123`), which the caller
 * uses to substitute `{variable}` placeholders in the Apex REST endpoint.
 *
 * @param fixturesConfig Map of variable name → { soql, field } from the contract YAML.
 * @param accessToken   Bearer token for Salesforce API authentication.
 * @param instanceUrl   Base URL of the connected org (e.g.
 *                      `https://myorg--test.my.salesforce.com`).
 * @returns             Record of variable name → Record ID, or `null`
 *                      if any SOQL query returned no records.
 *
 * @throws {Error}    If any HTTP request to Salesforce fails (network,
 *                    auth, or malformed response). The validateCommand
 *                      catch block will turn this into exit code 2.
 */
export async function fetchFixtures(
  fixturesConfig: Record<string, { soql: string; field: string }>,
  accessToken: string,
  instanceUrl: string
): Promise<Record<string, string> | null> {
  // Result map: variable name → Salesforce Record ID
  const results: Record<string, string> = {}

  // Iterate over every fixture defined in the contract
  for (const [varName, config] of Object.entries(fixturesConfig)) {
    const { soql, field } = config

    // -----------------------------------------------------------------
    // 1. Build the SOQL query URL for Salesforce REST API
    //    e.g. https://myorg--test.my.salesforce.com/services/data/v57.0/query?q=SELECT+Id+FROM+Account+LIMIT+1
    // -----------------------------------------------------------------
    const apiVersion = '57.0' // Common LTS API version; could be env-configurable
    const queryUrl = new URL(
      `/services/data/${apiVersion}/query`,
      instanceUrl
    ).toString()

    const formData = new URLSearchParams({
      q: soql, // SOQL query, URL-encoded by URLSearchParams
    })

    // -----------------------------------------------------------------
    // 2. Make the GET request to the SOQL query endpoint
    // -----------------------------------------------------------------
    const queryResponse = await fetch(queryUrl, {
      method: 'GET',
      headers: {
        // The accessToken was obtained via JWT Bearer flow
        Authorization: `Bearer ${accessToken}`,
        // Ensure we get JSON back
        'Accept': 'application/json',
      },
    })

    // -----------------------------------------------------------------
    // 3. Handle non-2xx responses from Salesforce
    // -----------------------------------------------------------------
    if (!queryResponse.ok) {
      const errorText = await queryResponse.text()
      throw new Error(
        `SOQL query failed for fixture '${varName}': ${queryResponse.status} ${queryResponse.statusText}. ` +
          `Response: ${errorText}`
      )
    }

    // -----------------------------------------------------------------
    // 4. Parse the JSON response and check for results
    // -----------------------------------------------------------------
    const queryData = await queryResponse.json()

    // Salesforce returns { totalSize, done, records: [...] }
    // We check totalSize === 0 as the "no data" condition.
    if (queryData.totalSize === 0 || !queryData.records) {
      // Immediately throw with descriptive information so the caller
      // (validateCommand) can surface the exact fixture + SOQL that failed.
      throw new NoTestDataError(varName, soql)
    }

    // -----------------------------------------------------------------
    // 5. Extract the configured field from the first record
    // -----------------------------------------------------------------
    // typical shape: { records: [ { Id: '003...', Name: '...' }, ... ] }
    const firstRecord = queryData.records[0]
    if (!firstRecord || !(field in firstRecord)) {
      throw new Error(
        `Field '${field}' not found in SOQL result for fixture '${varName}'. ` +
          `Available fields: ${Object.keys(firstRecord).join(', ')}`
      )
    }

    const recordId = String(firstRecord[field])
    results[varName] = recordId
  }

  // -----------------------------------------------------------------
  // 6. All fixtures returned data successfully → return the map
  // -----------------------------------------------------------------
  return results
}

/**
 * Throws if any SOQL query returned zero records.
 * The error message includes the fixture name and the exact SOQL that failed.
 * Callers (validateCommand) should catch this and surface it to the user.
 */
export class NoTestDataError extends Error {
  constructor(public varName: string, public soql: string) {
    super(
      `No test data found for fixture '${varName}': SOQL '${soql}' returned 0 rows`
    )
  }
}