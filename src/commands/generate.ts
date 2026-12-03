/**
 * commands/generate.ts
 *
 * `api-lens generate`: load configuration, read one or more OpenAPI
 * specifications, build contracts and write them as YAML files. No Salesforce
 * connection is made.
 */

import { dirname, relative, resolve } from 'node:path';
import { resolveConfig } from '../config/config-loader.js';
import type { RuntimeConfig } from '../config/resolve.js';
import { buildContractsFromSpec } from '../contract/generate.js';
import { writeContracts, type ContractToWrite, type WriteResult } from '../contract/writer.js';
import { ExitCode } from '../constants.js';
import { loadOpenAPISpec } from '../spec/loader.js';

export interface GenerateOptions {
  cwd: string;
  config?: string;
  profile?: string;
  /** OpenAPI specification files; relative paths resolve from `cwd`. */
  spec?: readonly string[];
  /** Output directory; a relative path resolves from `cwd`. */
  out?: string;
  overwrite?: boolean;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export interface GenerateSummary {
  outDir: string;
  dryRun: boolean;
  created: WriteResult[];
  skippedExisting: WriteResult[];
  untested: { operation: string; reason: string }[];
}

/**
 * Runs `api-lens generate` and returns the process exit code. Configuration,
 * spec and write problems all become exit code 2.
 */
export async function runGenerateCommand(options: GenerateOptions): Promise<number> {
  const stdout = options.stdout ?? ((line: string) => console.log(line));
  const stderr = options.stderr ?? ((line: string) => console.error(line));

  try {
    const summary = await generateContracts(options);
    printSummary(summary, options.cwd, stdout);
    return ExitCode.SUCCESS;
  } catch (error) {
    stderr(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return ExitCode.TOOL_ERROR;
  }
}

/** Loads config and specs, then writes (or plans) the generated contracts. */
export async function generateContracts(options: GenerateOptions): Promise<GenerateSummary> {
  const cwd = resolve(options.cwd);
  const specFlags =
    options.spec !== undefined && options.spec.length > 0
      ? options.spec.map((path) => resolve(cwd, path))
      : undefined;
  const outFlag = options.out === undefined ? undefined : resolve(cwd, options.out);
  const flags: Record<string, unknown> = {
    ...(options.config !== undefined ? { config: options.config } : {}),
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
    ...(specFlags !== undefined ? { spec: specFlags } : {}),
    ...(outFlag !== undefined ? { out: outFlag } : {}),
    ...(options.overwrite !== undefined ? { overwrite: options.overwrite } : {}),
  };

  const config = await resolveConfig({
    cwd,
    flags,
    env: options.env ?? process.env,
  });

  const base = config.configPath ? dirname(config.configPath) : cwd;
  const specs = specList(config.generate.spec, base);
  const outDir = resolve(base, config.generate.outDir);

  const contracts: ContractToWrite[] = [];
  const untested: GenerateSummary['untested'] = [];
  for (const specPath of specs) {
    const spec = await loadOpenAPISpec(specPath, config.validation.circularRefs);
    const result = buildContractsFromSpec(spec, specPath, config.generate, config.safety);
    contracts.push(...result.contracts.map(({ id, contract }) => ({ id, contract })));
    untested.push(...result.untested);
  }

  const writes = await writeContracts(outDir, contracts, {
    overwrite: config.generate.overwrite,
    dryRun: options.dryRun === true,
  });

  return {
    outDir,
    dryRun: options.dryRun === true,
    created: writes.filter((write) => write.status === 'created'),
    skippedExisting: writes.filter((write) => write.status === 'skipped-existing'),
    untested,
  };
}

function specList(spec: RuntimeConfig['generate']['spec'], base: string): string[] {
  if (spec === undefined)
    throw new Error(
      'No OpenAPI specification configured. Pass --spec <path> or set generate.spec.'
    );
  return (Array.isArray(spec) ? spec : [spec]).map((path) => resolve(base, path));
}

function printSummary(summary: GenerateSummary, cwd: string, stdout: (line: string) => void): void {
  const rows: [string, string, string][] = [];
  const createdStatus = summary.dryRun ? 'would-create' : 'created';
  for (const result of summary.created)
    rows.push([createdStatus, displayPath(result.path, cwd), '']);
  for (const result of summary.skippedExisting)
    rows.push([
      'skipped-existing',
      displayPath(result.path, cwd),
      'file already exists; pass --overwrite to replace it',
    ]);
  for (const item of summary.untested) rows.push(['untested', item.operation, item.reason]);

  if (rows.length === 0) {
    stdout('No contracts generated.');
    return;
  }

  const statusWidth = Math.max('STATUS'.length, ...rows.map(([status]) => status.length));
  const targetWidth = Math.max(
    'FILE / OPERATION'.length,
    ...rows.map(([, target]) => target.length)
  );
  stdout(`${'STATUS'.padEnd(statusWidth)}  ${'FILE / OPERATION'.padEnd(targetWidth)}  REASON`);
  for (const [status, target, reason] of rows)
    stdout(`${status.padEnd(statusWidth)}  ${target.padEnd(targetWidth)}  ${reason}`.trimEnd());

  const created = summary.dryRun
    ? `${summary.created.length} would be created`
    : `${summary.created.length} created`;
  stdout(
    `${created}, ${summary.skippedExisting.length} skipped existing, ${summary.untested.length} untested.`
  );
  if (summary.dryRun) stdout('Dry run: no files were written.');
}

function displayPath(path: string, cwd: string): string {
  const shown = relative(cwd, path);
  return shown.length > 0 ? shown : path;
}
