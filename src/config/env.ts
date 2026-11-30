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
