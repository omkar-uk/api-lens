/**
 * commands/generate.ts
 *
 * `api-lens generate`: load configuration, read one or more OpenAPI
 * specifications, build contracts and write them as YAML files. No Salesforce
 * connection is made.
 */

import { basename, dirname, extname, relative, resolve, sep } from 'node:path';
import { resolveConfig } from '../config/config-loader.js';
import { buildContractsFromSpec } from '../contract/generate.js';
import { discoverSpecFiles } from '../contract/spec-files.js';
import { writeContracts, type ContractToWrite, type WriteResult } from '../contract/writer.js';
import { ExitCode } from '../constants.js';
import { loadOpenAPISpec } from '../spec/loader.js';

export interface GenerateOptions {
  cwd: string;
  config?: string;
  profile?: string;
  /** OpenAPI files, directories or globs; relative paths resolve from `cwd`. */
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
  /** Files found while scanning a directory or glob that are not OpenAPI documents. */
  notSpecs: string[];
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
  const outFlag = options.out === undefined ? undefined : resolve(cwd, options.out);
  const specFlags =
    options.spec !== undefined && options.spec.length > 0 ? options.spec : undefined;
  const flags: Record<string, unknown> = {
    ...(options.config !== undefined ? { config: options.config } : {}),
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
    // Kept as typed: paths and globs from the command line are relative to `cwd`.
    ...(specFlags !== undefined ? { spec: [...specFlags] } : {}),
    ...(outFlag !== undefined ? { out: outFlag } : {}),
    ...(options.overwrite !== undefined ? { overwrite: options.overwrite } : {}),
  };

  const config = await resolveConfig({
    cwd,
    flags,
    env: options.env ?? process.env,
  });

  const base = config.configPath ? dirname(config.configPath) : cwd;
  if (config.generate.specs === undefined)
    throw new Error(
      'No OpenAPI specification configured. Pass --spec <path> or set generate.specs.'
    );
  // Entries given with --spec are relative to cwd; entries from the config file to its folder.
  const specBase = specFlags !== undefined ? cwd : base;
  const { files: specs, skipped } = await discoverSpecFiles(config.generate.specs, specBase);
  const outDir = resolve(base, config.generate.outDir);

  const contracts: ContractToWrite[] = [];
  const untested: GenerateSummary['untested'] = [];
  const names = new Set<string>();
  for (const specPath of specs) {
    const spec = await loadOpenAPISpec(specPath, config.validation.circularRefs);
    const result = buildContractsFromSpec(spec, specPath, config.generate, config.safety);
    // Contract files must stay portable: point at the spec relative to cwd, not an absolute path.
    const portableSpec = relative(cwd, specPath).split(sep).join('/');
    // With several specs, two operations can share an id; keep each spec in its own folder.
    const folder = specs.length > 1 ? uniqueFolder(specPath, cwd, names) : '';
    contracts.push(
      ...result.contracts.map(({ id, contract }) => ({
        id: folder === '' ? id : `${folder}/${id}`,
        contract: { ...contract, spec: portableSpec },
      }))
    );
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
    notSpecs: skipped.map((item) => item.file),
  };
}

/** Folder name for one spec: its path from cwd without extension, made unique and file-safe. */
function uniqueFolder(specPath: string, cwd: string, taken: Set<string>): string {
  const rel = relative(cwd, specPath);
  const path = rel.startsWith('..') ? basename(specPath) : rel;
  const stem = path.slice(0, path.length - extname(path).length);
  let name =
    stem
      .split(sep)
      .join('-')
      .replace(/[^A-Za-z0-9._-]+/g, '_') || 'spec';
  for (let n = 2; taken.has(name); n += 1) name = `${name}-${n}`;
  taken.add(name);
  return name;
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
  for (const file of summary.notSpecs)
    rows.push([
      'not-a-spec',
      displayPath(file, cwd),
      'found while scanning; no openapi/swagger key',
    ]);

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
