/**
 * Splits repeated and/or comma-separated source values (`a,b` or `a` `b`),
 * trimming whitespace and dropping blanks. Validation is left to the schema.
 */
export function parseSourceList(values: readonly string[]): string[] {
  return values
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value !== '');
}

export function environmentLayer(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  const mapping = [
    ['SF_LOGIN_URL', 'loginUrl'],
    ['SF_API_VERSION', 'apiVersion'],
  ] as const;

  for (const [name, key] of mapping)
    if (env[name] !== undefined && env[name] !== '') {
      output['org'] = { ...(output['org'] as object | undefined), [key]: env[name] };
    }

  if (env['API_LENS_AUTH'] !== undefined && env['API_LENS_AUTH'] !== '')
    output['org'] = { ...(output['org'] as object | undefined), auth: env['API_LENS_AUTH'] };

  if (env['SF_TARGET_ORG'] !== undefined && env['SF_TARGET_ORG'] !== '')
    output['metrics'] = {
      ...(output['metrics'] as object | undefined),
      sfCli: { targetOrg: env['SF_TARGET_ORG'] },
    };

  if (env['API_LENS_METRICS'] !== undefined && env['API_LENS_METRICS'] !== '') {
    const value = env['API_LENS_METRICS'].toLowerCase();

    if (!['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'].includes(value))
      throw new Error('API_LENS_METRICS: invalid boolean value');
    output['metrics'] = {
      ...(output['metrics'] as object | undefined),
      enabled: !['false', '0', 'no', 'off'].includes(value),
    };
  }

  if (env['API_LENS_SOQL_DETAILS'] !== undefined && env['API_LENS_SOQL_DETAILS'] !== '') {
    const value = env['API_LENS_SOQL_DETAILS'].toLowerCase();
    if (!['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'].includes(value))
      throw new Error('API_LENS_SOQL_DETAILS: invalid boolean value');
    output['metrics'] = {
      ...(output['metrics'] as object | undefined),
      soqlDetails: !['false', '0', 'no', 'off'].includes(value),
    };
  }

  if (env['API_LENS_CONTRACT_SOURCE'] !== undefined) {
    const sources = parseSourceList([env['API_LENS_CONTRACT_SOURCE']]);
    if (sources.length > 0) output['contracts'] = { source: sources };
  }

  if (env['API_LENS_FORMAT'] !== undefined && env['API_LENS_FORMAT'] !== '')
    output['output'] = { format: env['API_LENS_FORMAT'] };

  if (env['API_LENS_REPORT_FILE'] !== undefined && env['API_LENS_REPORT_FILE'] !== '')
    output['output'] = {
      ...(output['output'] as object | undefined),
      reportFile: env['API_LENS_REPORT_FILE'],
    };

  if (
    env['API_LENS_MARKDOWN_REPORT_FILE'] !== undefined &&
    env['API_LENS_MARKDOWN_REPORT_FILE'] !== ''
  )
    output['output'] = {
      ...(output['output'] as object | undefined),
      markdownReportFile: env['API_LENS_MARKDOWN_REPORT_FILE'],
    };

  if (env['API_LENS_VERBOSE'] !== undefined && env['API_LENS_VERBOSE'] !== '') {
    const value = env['API_LENS_VERBOSE'].toLowerCase();
    if (!['true', 'false', '1', '0', 'yes', 'no', 'on', 'off', ''].includes(value))
      throw new Error(`API_LENS_VERBOSE: invalid boolean value`);
    output['output'] = {
      ...(output['output'] as object | undefined),
      verbose: !['false', '0', 'no', 'off', ''].includes(value),
    };
  }

  return output;
}
