import { z } from 'zod';
import { loadYaml } from '../config/yaml-loader.js';
import { loadOpenAPISpec } from '../spec/loader.js';
import { validateRoute } from '../validator/schema.js';
import { getAuthCredentials, loadAuthOptionsFromEnv } from '../auth/jwt.js';
import { ExitCode, NoTestDataError } from '../cli.js';
import { fetchFixtures } from '../salesforce/client.js';

interface validateOptions {
  verbose?: boolean;
  json?: boolean;
}

const ContractSchema = z.object({
  spec: z.string().describe('Path to OpenAPI specification file'),
  endpoint: z.string().describe('Apex REST endpoint path (e.g. /account/v1/{accountId})'),
  method: z.enum(['GET', 'PUT', 'POST', 'DELETE']).describe('HTTP method'),
  fixtures: z.record(
    z.string(),
    z.object({
      soql: z.string(),
      field: z.string(),
    })
  ),
});

type Contract = z.infer<typeof ContractSchema>;

export async function validateCommand(contractFile: string, options: validateOptions) {
  // 1. Load contract YAML
  const rawContract = await loadYaml<Contract>(contractFile);
  const parsed = ContractSchema.safeParse(rawContract);
  if (!parsed.success) {
    console.error('Contract validation failed:', parsed.error.message);
    process.exitCode = ExitCode.TOOL_ERROR;
    return;
  }

  const contract = parsed.data;

  // 2. Load & resolve OpenAPI spec (resolves $ref links)
  const spec = await loadOpenAPISpec(contract.spec);

  // 3. Pre-check: confirm path and method exist in the spec
  const route = validateRoute(spec, contract.endpoint, contract.method);
  if (!route.ok) {
    console.error(`Error: ${route.message}`);
    process.exitCode = ExitCode.TOOL_ERROR;
    return;
  }

  // 4. Authenticate with JWT...
  const authOptions = loadAuthOptionsFromEnv();
  const { accessToken, instanceUrl } = await getAuthCredentials(authOptions);

  // 5. Fetch test data via SOQL...
  let fixtures: Record<string, string>;
  try {
    const apiVersion = process.env.SF_API_VERSION;
    if (!apiVersion) throw new Error('Missing required env var: SF_API_VERSION');

    fixtures = (await fetchFixtures(contract.fixtures, {
      accessToken,
      instanceUrl,
      apiVersion,
    })) as Record<string, string>;
  } catch (error: any) {
    if (error instanceof NoTestDataError) {
      console.error(`Error: ${error.message}`);
    } else {
      console.error(`Error: ${error.message}`);
    }
    process.exitCode = ExitCode.TOOL_ERROR;
    return;
  }
  // etc.
}
