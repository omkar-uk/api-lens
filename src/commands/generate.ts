/**
 * commands/generate.ts
 *
 * `api-lens generate`: load configuration, read one or more OpenAPI
 * specifications, build contracts and write them as YAML files. No Salesforce
 * connection is made.
 *
 * This module is the core of the `generate` subcommand. Its responsibilities are:
 * 1. Resolve configuration (config file, profile, spec paths, output directory)
 * 2. Discover and load OpenAPI specification files
 * 3. Build contract objects from each specification
 * 4. Write contracts as YAML files (or plan them in dry-run mode)
 * 5. Summarize results (created, skipped, untested, non-spec files)
 *
 * All operations are relative to the provided `cwd` working directory. No
 * Salesforce API calls are made — this command only processes local OpenAPI
 * documents and generates contract YAML files.
 */

import { basename, dirname, extname, relative, resolve, sep } from 'node:path';
import { resolveConfig } from '../config/config-loader.js';
import { buildContractsFromSpec } from '../contract/generate.js';
import { discoverSpecFiles } from '../contract/spec-files.js';
import { writeContracts, type ContractToWrite, type WriteResult } from '../contract/writer.js';
import { ExitCode } from '../constants.js';
import { loadOpenAPISpec } from '../spec/loader.js';

export interface GenerateOptions {
  /** Current working directory; all relative paths resolve from here. */
  cwd: string;
  /** Path to the api-lens configuration file (optional). */
  config?: string;
  /** Profile name to select from the configuration (optional). */
  profile?: string;
  /** OpenAPI files, directories or glob patterns; relative paths resolve from `cwd`. */
  spec?: readonly string[];
  /** Output directory; a relative path resolves from `cwd`. */
  out?: string;
  /** If true, overwrite existing output files without prompting. */
  overwrite?: boolean;
  /** If true, plan what would be written without actually writing files. */
  dryRun?: boolean;
  /** Environment variables to override during configuration resolution. */
  env?: NodeJS.ProcessEnv;
  /** Optional callback receiving stdout output lines (for testability). */
  stdout?: (line: string) => void;
  /** Optional callback receiving stderr output lines (for testability). */
  stderr?: (line: string) => void;
}

export interface GenerateSummary {
  /** Absolute path to the output directory from which contracts were written. */
  outDir: string;
  /** If true, no files were actually written (only planned). */
  dryRun: boolean;
  /** Contracts that were successfully created/written. */
  created: WriteResult[];
  /** Contracts that were skipped because they already existed. */
  skippedExisting: WriteResult[];
  /** Operations that could not be fully tested against the spec. */
  untested: { operation: string; reason: string }[];
  /** Files encountered during spec discovery that lack an openapi/swagger key. */
  notSpecs: string[];
}

/**
 * Runs `api-lens generate` and returns the process exit code.
 *
 * Exit code meanings:
 *   0 - SUCCESS: command completed successfully
 *   2 - TOOL_ERROR: configuration, spec, or write errors occurred
 *   Other: unexpected errors
 *
 * Problems with configuration, specification discovery, or writing contracts
 * all result in exit code 2, and the error details are written to stderr.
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

/**
 * Loads configuration, discovers OpenAPI specifications, builds contracts from
 * them, and writes (or plans) the resulting contract YAML files.
 *
 * Steps performed:
 * 1. Resolve configuration using the provided flags and/or config file.
 * 2. Discover specification files matching the configured patterns.
 * 3. Load each spec and build contract objects from it.
 * 4. Write contracts to the output directory (or plan them in dry-run mode).
 * 5. Return a summary of what was created, skipped, could not be tested, or
 *    was found to not be a spec.
 *
 * Exit-related notes:
 * - Configuration errors, missing specs, or write failures result in an thrown
 *   error, which `runGenerateCommand` catches and translates to exit code 2.
 * - The `dryRun` flag causes files to be planned but not written.
 */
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

/**
 * Generates a unique, file-safe folder name for a specification file.
 *
 * When multiple specs are processed, each needs its own subfolder to prevent
 * operation ID collisions. This function creates a folder name from the spec's
 * relative path (from `cwd`), stripping the extension and replacing path
 * separators with dashes. If the name collides with a previously used name,
 * a numeric suffix (-2, -3, etc.) is appended.
 *
 * @param specPath - Absolute or relative path to the spec file.
 * @param cwd - Current working directory used as the base for relative paths.
 * @param taken - Set of folder names already assigned to earlier specs; used
 *                to ensure uniqueness by appending suffixes if needed.
 * @returns A unique folder name (empty string if there's only one spec, so no
 *          folder prefix is needed).
 */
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

/**
 * Prints a formatted summary of the generate operation results to stdout.
 *
 * The summary includes:
 * - Created/planed contracts (with status and file path)
 * - Skipped-existing files (with reason)
 * - Untested operations (with reason)
 * - Non-spec files found during scanning (with path)
 *
 * Output format is a aligned table with STATUS, FILE/OPERATION, and REASON
 * columns, followed by a summary line counting created, skipped, and untested
 * items. If the summary is empty (no contracts to report), a "No contracts
 * generated." message is printed instead.
 *
 * @param summary - The generate summary containing results to display.
 * @param cwd - Current working directory used to make paths relative in output.
 * @param stdout - Callback to write output lines to (defaults to console.log).
 */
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

/**
 * Converts an absolute path to a relative path from `cwd` for display purposes.
 *
 * If the path is within the cwd, the relative path is returned (e.g.
 * "specs/petstore.yaml"). If the path is outside cwd, the original absolute
 * path is returned unchanged.
 *
 * @param path - The absolute path to display.
 * @param cwd - The current working directory used as the base for relativity.
 * @returns A relative path relative to cwd, or the original path if it cannot
 *          be made relative.
 */
function displayPath(path: string, cwd: string): string {
  const shown = relative(cwd, path);
  return shown.length > 0 ? shown : path;
}
