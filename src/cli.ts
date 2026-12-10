#!/usr/bin/env node
import { Command } from 'commander';
import { validateCommand, type ValidateOptions } from './commands/validate.js';
import { runGenerateCommand } from './commands/generate.js';
import { ExitCode } from './constants.js';
import { resolveUiMode } from './tui/terminal.js';
import { TuiPresenter } from './tui/index.js';
import 'dotenv/config';

import { resolveConfig } from './config/config-loader.js';
import { loadYaml } from './config/yaml-loader.js';
import { parseSourceList } from './config/env.js';
import { ConfigSchema } from './config/schema.js';
import type { RuntimeConfig } from './config/resolve.js';
import { z } from 'zod';
import { discoverContracts } from './config/discover-contracts.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { renderJUnit } from './report/junit.js';
import { renderMarkdown } from './report/markdown.js';
import type { RunOutcome } from './validation/events.js';
import type { ValidationPresenter } from './validation/presenter.js';
import { ConsolePresenter } from './validation/presenter.js';
import { createSfRunner } from './sfcli/runner.js';
import { assertSfCliUsable, resolveSessionPlan, type SfPreflight } from './sfcli/session.js';
import { createSessionHolder, type SessionHolder } from './contract/session.js';
import { loadAuthOptionsFromEnv } from './auth/jwt.js';
import { safeDiagnostic } from './report/sanitize.js';
import {
  assertUniqueContractIds,
  buildContractWorkItems,
  buildGeneratedWorkItems,
  buildSalesforceWorkItems,
  filterContractWorkItems,
  saveSalesforceContracts,
  untestedExitCode,
  type ContractWorkItem,
  type CoverageSummary,
} from './contract/work-items.js';
import { summarizeOutcomes } from './validation/outcome-summary.js';

export { ExitCode } from './constants.js';

const program = new Command();
const API_LENS_VERSION = '0.1.0';
const SOURCE_HELP =
  'Contract source: files, generate or salesforce (repeatable or comma separated)';

const configCommand = program.command('config').description('Inspect and validate configuration.');

configCommand
  .command('show')
  .option('--json')
  .option('--config <path>')
  .option('--profile <name>')
  .option('--metrics', 'Show the resolved config with metrics enabled')
  .option('--no-metrics', 'Show the resolved config with metrics disabled')
  .option('--source <source>', SOURCE_HELP, collectSource)
  .action(async (options, command) => {
    try {
      const config = await resolveConfig({
        cwd: process.cwd(),
        flags: {
          config: options.config,
          profile: options.profile,
          metrics: command.getOptionValueSource('metrics') === 'cli' ? options.metrics : undefined,
          source:
            command.getOptionValueSource('source') === 'cli'
              ? parseSourceList(options.source ?? [])
              : undefined,
        },
        env: process.env,
      });
      console.log(
        options.json
          ? JSON.stringify(config, null, 2)
          : `${JSON.stringify(config, null, 2)}\nSources: ${JSON.stringify(config.provenance, null, 2)}`
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = ExitCode.TOOL_ERROR;
    }
  });

configCommand
  .command('validate')
  .argument('[path]')
  .action(async (path: string | undefined) => {
    try {
      if (path) ConfigSchema.parse(await loadYaml<unknown>(path));
      else await resolveConfig({ cwd: process.cwd(), env: process.env });
      console.log('Configuration is valid.');
    } catch (error) {
      console.error(
        `${path ?? 'config'}: ${error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error)}`
      );
      process.exitCode = ExitCode.TOOL_ERROR;
    }
  });

// Exported error class used when a SOQL query returns zero records.
export class NoTestDataError extends Error {
  constructor(message: string) {
    super(message);
  }
}

program
  .name('api-lens')
  .description('Validate live Salesforce Apex REST endpoints against OpenAPI specifications.')
  .version(API_LENS_VERSION)
  .addHelpText(
    'after',
    `
Examples:
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml
  $ api-lens validate src/salesforce/contacts/contacts.v1.get.contract.yaml --verbose
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml --json
  $ api-lens generate --spec src/salesforce/contacts/contacts.v1.api.yaml --out contracts/generated

Exit codes:
  0  All contract checks passed
  1  Response failed OpenAPI schema validation
  2  Tool error (invalid config, auth failure, missing test data, or network error)

Run "api-lens <command> --help" for command-specific flags and environment variables.`
  );

program
  .command('validate')
  .description('Validate an Apex REST endpoint against its OpenAPI contract.')
  .argument('[contract-files...]', 'Contract files (defaults to configured discovery patterns)')
  .option('--config <path>', 'Configuration file')
  .option('--profile <name>', 'Configuration profile')
  .option('--format <format>', 'Output format (auto, table, json, junit, markdown)')
  .option('-v, --verbose', 'Enable detailed output (default: false)')
  .option('--json', 'Output results in JSON format (default: false)')
  .option('--no-ui', 'Disable the interactive terminal interface (default: enabled on TTY)')
  .option('--no-animation', 'Disable spinner and reveal animations (default: enabled on TTY)')
  .option('--no-color', 'Disable ANSI colours (default: enabled on TTY)')
  .option('--ascii', 'Use ASCII symbols instead of Unicode (default: auto-detected)')
  .option('--inspect', 'Browse validation errors interactively after a failure (default: false)')
  .option('--metrics', 'Collect Salesforce CLI metrics for endpoint requests')
  .option('--no-metrics', 'Disable Salesforce CLI metrics for endpoint requests')
  .option('--soql-details', 'Collect Apex-side SOQL details from a Salesforce debug log')
  .option('--source <source>', SOURCE_HELP, collectSource)
  .option(
    '--save-contracts <dir>',
    'Write the contracts built from Salesforce test cases to this directory (overrides testCases.saveTo)'
  )
  .option(
    '--case <name>',
    'Run only cases with this name (repeatable, case-insensitive)',
    collect,
    []
  )
  .option('--tag <tag>', 'Run only cases with this tag (repeatable, case-insensitive)', collect, [])
  .addHelpText(
    'after',
    `
Examples:
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml --verbose --no-ui
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml --json

JWT authentication environment variables (required only when org.auth: jwt):
  SF_CONSUMER_KEY   Connected / External Client App consumer key
  SF_USERNAME       Salesforce integration username
  SF_PRIVATE_KEY    RSA private key in PEM format
  API_LENS_AUTH     Optional login mode: jwt (default) or sf-cli
  SF_TARGET_ORG     Required for target-org metrics sessions or org.auth: sf-cli
  --metrics         Enable Salesforce CLI endpoint metrics
  --no-metrics      Disable metrics, overriding config and environment
  --soql-details    Opt in to org trace-flag setup to collect Apex SOQL query details
  SF_API_VERSION    Optional Salesforce REST API version override (default: 61.0)
  SF_LOGIN_URL      Optional login URL override (default: https://test.salesforce.com)

Exit codes:
  0  All contract checks passed
  1  Response failed OpenAPI schema validation
  2  Tool error (invalid config, auth failure, missing test data, network error, or required metrics unavailable)`
  )

  .action(async (contractFiles: string[], options, command) => {
    try {
      const config = await resolveConfig({
        cwd: process.cwd(),
        flags: {
          ...options,
          config: command.getOptionValue('config'),
          profile: command.getOptionValue('profile'),
          verbose: command.getOptionValueSource('verbose') === 'cli' ? options.verbose : undefined,
          json: command.getOptionValueSource('json') === 'cli' ? options.json : undefined,
          ui: command.getOptionValueSource('ui') === 'cli' ? options.ui : undefined,
          animation:
            command.getOptionValueSource('animation') === 'cli' ? options.animation : undefined,
          color: command.getOptionValueSource('color') === 'cli' ? options.color : undefined,
          ascii: command.getOptionValueSource('ascii') === 'cli' ? options.ascii : undefined,
          inspect: command.getOptionValueSource('inspect') === 'cli' ? options.inspect : undefined,
          metrics: command.getOptionValueSource('metrics') === 'cli' ? options.metrics : undefined,
          soqlDetails:
            command.getOptionValueSource('soqlDetails') === 'cli' ? options.soqlDetails : undefined,
          source:
            command.getOptionValueSource('source') === 'cli'
              ? parseSourceList(options.source ?? [])
              : undefined,
          saveContracts:
            typeof options.saveContracts === 'string' ? options.saveContracts : undefined,
        },
        env: process.env,
      });

      const settings: RuntimeConfig = config;
      const output = settings.output;
      const explicitJson = command.getOptionValueSource('json') === 'cli' && options.json === true;
      const machineStdout =
        explicitJson || (!output.reportFile && ['json', 'junit'].includes(String(output.format)));
      const contractsConfig = config.contracts;
      // Explicit contract paths always run; the `files` source discovers them otherwise.
      const sources = config.contracts.source;
      const usesSalesforce = sources.includes('salesforce');
      if (typeof options.saveContracts === 'string' && !usesSalesforce)
        throw new Error(
          '--save-contracts needs contracts.source to include "salesforce" (for example --source salesforce).'
        );
      // Fail before anything runs when the Salesforce test cases cannot be read.
      if (usesSalesforce && config.org.auth !== 'sf-cli')
        loadAuthOptionsFromEnv(config.org.loginUrl);
      const sfRunner = createSfRunner(config.metrics.sfCli.command);
      const shared: { preflight?: SfPreflight } = {};
      // One lazy Salesforce login for the whole run, shared by the test case
      // source and every work item. The promise is memoised so concurrent
      // callers can never create two holders.
      let holderPromise: Promise<SessionHolder> | undefined;
      const ensureSession = (): Promise<SessionHolder> => {
        holderPromise ??= (async () => {
          const preflight = await assertSfCliUsable(config, sfRunner);
          if (preflight !== undefined) shared.preflight = preflight;
          return createSessionHolder({
            config,
            sessionPlan: await resolveSessionPlan(config, sfRunner, preflight),
          });
        })();
        return holderPromise;
      };
     
      const logLine = (line: string): void =>
        machineStdout ? console.error(line) : console.log(line);
      const files =
        sources.includes('files') || contractFiles.length > 0
          ? contractFiles.length
            ? contractFiles.map((file) => resolve(process.cwd(), file))
            : await discoverContracts(contractsConfig)
          : [];
      files.sort();
      const generated = sources.includes('generate')
        ? await buildGeneratedWorkItems(
            config,
            config.configPath ? dirname(config.configPath) : process.cwd()
          )
        : undefined;
      const coverage: CoverageSummary | undefined = generated?.coverage;
      const salesforce = usesSalesforce
        ? await buildSalesforceWorkItems(config, {
            sessionHolder: await ensureSession(),
            baseDir: config.configPath ? dirname(config.configPath) : process.cwd(),
            onNote: (message) => {
              if (settings.output.verbose) logLine(safeDiagnostic(message));
            },
          })
        : undefined;
      for (const warning of salesforce?.warnings ?? [])
        console.error(`Warning: ${safeDiagnostic(warning)}`);
      if (
        files.length === 0 &&
        salesforce === undefined &&
        (generated === undefined || generated.items.length === 0)
      )
        throw new Error(
          generated === undefined
            ? 'No contract files matched the configured include patterns.'
            : `No contracts were generated: ${generated.coverage.untested.length} operation(s) are untested${
                generated.coverage.untested[0]
                  ? ` (for example ${generated.coverage.untested[0].operation}: ${generated.coverage.untested[0].reason})`
                  : ''
              }.`
        );
      const workItems = [
        ...(await buildContractWorkItems(files)),
        ...(generated?.items ?? []),
        ...(salesforce?.items ?? []),
      ];
      assertUniqueContractIds(workItems);
      const filters = { cases: options.case ?? [], tags: options.tag ?? [] };
      const filtered = filterContractWorkItems(workItems, filters);
      if ((filters.cases.length > 0 || filters.tags.length > 0) && filtered.matchedCases === 0) {
        const cases = filtered.availableCases.length
          ? filtered.availableCases.join(', ')
          : '(none)';
        const tags = filtered.availableTags.length ? filtered.availableTags.join(', ') : '(none)';
        throw new Error(
          `No cases matched the provided filters. Available cases: ${cases}. Available tags: ${tags}.`
        );
      }
      const selected = filtered.items;
      const sessionHolder = await ensureSession();
      const saveTo = usesSalesforce ? config.testCases.saveTo : null;
      if (saveTo !== null) {
        // A path from --save-contracts is relative to the cwd; one from the
        // config file is relative to that file.
        const base =
          typeof options.saveContracts === 'string' || !config.configPath
            ? process.cwd()
            : dirname(config.configPath);
        const outDir = resolve(base, saveTo);
        const written = await saveSalesforceContracts(selected, outDir);
        if (written.length > 0)
          logLine(`Saved ${written.length} contract file(s) from Salesforce to ${outDir}`);
      }
      const colorDisabled = output.color === false;
      const mode = resolveUiMode({
        ui:
          output.ui === true &&
          settings.output.format === 'auto' &&
          settings.run.repeat === 1 &&
          settings.run.concurrency === 1,
        json: (output.format === 'json' || output.format === 'junit') && !output.reportFile,
        colorDisabled,
        stdinIsTTY: process.stdin.isTTY,
        stdoutIsTTY: process.stdout.isTTY,
      });

      // A TuiPresenter renders exactly one run (it disposes the terminal when
      // that run finishes), so every work item gets its own instance.
      // The application header is shown once per run, not once per work item.
      let headerShown = false;
      const createTuiPresenter = (): TuiPresenter | undefined => {
        if (!mode.enabled || machineStdout) return undefined;
        try {
          const showHeader = !headerShown;
          const presenter = new TuiPresenter({
            header: showHeader,
            animation: output.animation === true,
            inspect: output.inspect === true,
            verbose: output.verbose === true,
            colorDisabled,
            forceAscii: output.ascii === true,
          });
          headerShown = true;
          return presenter;
        } catch {
          // Fall back to plain output if the terminal cannot be initialised.
          return undefined;
        }
      };

      const fixtureCache = new Map<string, Promise<string>>();
      const validateOptions: ValidateOptions = {
        config,
        verbose: settings.output.verbose,
        json: explicitJson || (output.format === 'json' && !output.reportFile),
        ...(settings.output.ascii ? { ascii: true } : {}),
        sfRunner,
        ...(shared.preflight ? { sfPreflight: shared.preflight } : {}),
        fixtureCache,
        sessionHolder,
      };
      let highest = 0;
      const outcomes: {
        name: string;
        outcome: RunOutcome;
        contract?: string;
        case?: string;
      }[] = [];
      const times = new Map<string, number[]>();
      const repetitions = settings.run.repeat;
      const jobs = selected.flatMap((item) =>
        Array.from({ length: repetitions }, () => ({ item, name: item.name }))
      );
      const completed: {
        name: string;
        outcome: RunOutcome;
        contract?: string;
        case?: string;
        quiet?: QuietPresenter;
      }[] = [];
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (cursor < jobs.length) {
          const index = cursor++;
          const job = jobs[index];
          if (!job || (settings.run.failFast && highest > 0)) return;
          const quiet = machineStdout
            ? new QuietPresenter(settings.output.verbose)
            : settings.run.concurrency > 1
              ? new QuietPresenter()
              : undefined;
          const tui = quiet ? undefined : createTuiPresenter();
          const options = quiet
            ? { ...validateOptions, presenter: quiet }
            : tui
              ? { ...validateOptions, presenter: tui }
              : validateOptions;
          const outcome = await runWorkItem(job.item, job.name, options);
          completed[index] = {
            name: job.name,
            outcome,
            ...(job.item.resolved?.caseName !== undefined &&
            job.item.resolved.origin.kind !== 'salesforce'
              ? {
                  contract: job.item.resolved.origin.detail,
                  case: job.item.resolved.caseName,
                }
              : {}),
            ...(quiet ? { quiet } : {}),
          };
          highest = Math.max(highest, outcome.exitCode);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(settings.run.concurrency, jobs.length) }, worker)
      );
      for (const item of completed)
        if (item) {
          if (item.quiet && !machineStdout) item.quiet.flush(item.outcome, validateOptions);
          outcomes.push({
            name: item.name,
            outcome: item.outcome,
            ...(item.contract !== undefined ? { contract: item.contract } : {}),
            ...(item.case !== undefined ? { case: item.case } : {}),
          });
          if (item.outcome.kind === 'report') {
            const values = times.get(item.name) ?? [];
            values.push(item.outcome.report.response_time);
            times.set(item.name, values);
          }
        }
      if (repetitions > 1 && !machineStdout)
        for (const [file, values] of times)
          if (values.length)
            console.log(
              `${file}: min ${Math.min(...values).toFixed(2)} ms, avg ${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)} ms, max ${Math.max(...values).toFixed(2)} ms`
            );
      const reportFile =
        settings.output.format === 'markdown'
          ? (settings.output.markdownReportFile ?? defaultMarkdownReportFile(API_LENS_VERSION))
          : settings.output.reportFile;
      if (reportFile) {
        await mkdir(dirname(reportFile), { recursive: true });
        await writeFile(
          reportFile,
          settings.output.format === 'junit'
            ? renderJUnit(outcomes)
            : settings.output.format === 'markdown'
              ? renderMarkdown(outcomes, { generatedAt: new Date(), version: API_LENS_VERSION })
              : JSON.stringify(coverage ? { coverage, outcomes } : outcomes, null, 2)
        );
        if (settings.output.format === 'markdown')
          console.log(`Markdown report written to ${reportFile}`);
      }
      if (machineStdout)
        console.log(
          explicitJson || settings.output.format === 'json'
            ? JSON.stringify(
                coverage
                  ? { coverage, outcomes }
                  : outcomes.length === 1 &&
                      repetitions === 1 &&
                      outcomes[0]?.outcome.kind === 'report'
                    ? outcomes[0].outcome.report
                    : outcomes,
                null,
                2
              )
            : renderJUnit(outcomes)
        );
      if (coverage) {
        const log = machineStdout ? console.error : console.log;
        log(
          `Coverage: ${coverage.tested} of ${coverage.total} spec operations have a contract, ${coverage.untested.length} untested.`
        );
        for (const item of coverage.untested)
          log(`Warning: untested ${item.operation}: ${item.reason}`);
        if (settings.output.verbose)
          for (const file of generated?.notSpecs ?? [])
            log(`Note: skipped ${file} (not an OpenAPI document).`);
      }
      const untestedCode = untestedExitCode(coverage, settings.validation.failOnUntested);
      if (untestedCode > 0)
        console.error(
          `Error: validation.failOnUntested is set and ${coverage?.untested.length ?? 0} operation(s) have no contract.`
        );
      highest = Math.max(highest, untestedCode);
      if (!machineStdout && (selected.length > 1 || repetitions > 1)) {
        const summary = summarizeOutcomes(outcomes);
        const totals = metricsTotals(outcomes);
        const metricSummary = totals
          ? [
              totals.maxCpu === undefined ? undefined : `max CPU ${totals.maxCpu} ms`,
              totals.totalSoql === undefined ? undefined : `total SOQL ${totals.totalSoql}`,
            ]
              .filter((value): value is string => value !== undefined)
              .join(', ')
          : '';
        console.log(
          `Summary: ${summary.passed} passed, ${summary.failed} failed, ${summary.errors} errors, ${summary.skipped} skipped${settings.metrics.enabled && metricSummary ? ` | Metrics: ${metricSummary}` : ''}`
        );
      }
      process.exitCode = highest || undefined;
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = ExitCode.TOOL_ERROR;
    }
  });

program
  .command('generate')
  .description('Generate contract files from an OpenAPI specification.')
  .option(
    '--spec <path>',
    'OpenAPI file, directory or glob to generate from (repeatable)',
    collect,
    []
  )
  .option('--out <dir>', 'Output directory for generated contract files')
  .option('--overwrite', 'Replace existing generated contract files')
  .option('--dry-run', 'Print what would be written without creating files')
  .option('--config <path>', 'Configuration file')
  .option('--profile <name>', 'Configuration profile')
  .addHelpText(
    'after',
    `
Examples:
  $ api-lens generate --spec src/salesforce/contacts/contacts.v1.api.yaml
  $ api-lens generate --spec spec.yaml --out contracts/generated --overwrite
  $ api-lens generate --dry-run

Exit codes:
  0  Contracts generated (or planned, with --dry-run)
  2  Tool error (invalid configuration, OpenAPI specification, or output path)`
  )
  .action(async (options, command) => {
    const specs = Array.isArray(options.spec) ? (options.spec as string[]) : [];
    process.exitCode = await runGenerateCommand({
      cwd: process.cwd(),
      ...(specs.length > 0 ? { spec: specs } : {}),
      ...(typeof options.out === 'string' ? { out: options.out } : {}),
      ...(command.getOptionValueSource('overwrite') === 'cli'
        ? { overwrite: options.overwrite === true }
        : {}),
      ...(options.dryRun === true ? { dryRun: true } : {}),
      ...(typeof options.config === 'string' ? { config: options.config } : {}),
      ...(typeof options.profile === 'string' ? { profile: options.profile } : {}),
      env: process.env,
    });
  });

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function collectSource(value: string, previous: string[] | undefined): string[] {
  return [...(previous ?? []), value];
}

function runWorkItem(
  item: ContractWorkItem,
  name: string,
  options: ValidateOptions
): Promise<RunOutcome> {
  if (item.resolved !== undefined)
    return validateCommand(name, { ...options, resolved: item.resolved });
  if (item.fallbackFile !== undefined) return validateCommand(item.fallbackFile, options);
  return validateCommand(name, {
    ...options,
    failure: {
      message: item.error ?? 'Contract expansion failed',
      phase: 'contract-validation',
    },
  });
}

function defaultMarkdownReportFile(version: string): string {
  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .replace('Z', '');
  return resolve(
    process.cwd(),
    'reports',
    `api-lens-report_${timestamp}_v${version}_${process.pid}.md`
  );
}

function metricsTotals(outcomes: readonly { outcome: RunOutcome }[]):
  | {
      maxCpu?: number;
      totalSoql?: number;
    }
  | undefined {
  const metrics = outcomes.flatMap(({ outcome }) =>
    outcome.kind === 'report' && outcome.report.metrics?.status === 'collected'
      ? [outcome.report.metrics]
      : []
  );
  if (metrics.length === 0) return undefined;
  const cpu = metrics.flatMap((metric) =>
    metric.limits?.cpuTimeMs ? [metric.limits.cpuTimeMs.used] : []
  );
  const soql = metrics.flatMap((metric) =>
    metric.limits?.soqlQueries ? [metric.limits.soqlQueries.used] : []
  );
  if (cpu.length === 0 && soql.length === 0) return undefined;
  return {
    ...(cpu.length ? { maxCpu: Math.max(...cpu) } : {}),
    ...(soql.length ? { totalSoql: soql.reduce((sum, value) => sum + value, 0) } : {}),
  };
}

// Only parse argv when this file is the entry point (not when imported in tests)
const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('cli.js') ||
    process.argv[1].endsWith('cli.ts') ||
    process.argv[1].endsWith('api-lens'));

if (isMain) {
  void runCli();
}

/**
 * Run the CLI as a process and exit once Commander has finished its work.
 * Setting process.exitCode alone can leave CI waiting on unrelated referenced
 * handles (for example, idle network or terminal handles) after the command
 * itself has completed. Flush both output streams before exiting so reports
 * and diagnostics are not truncated.
 */
async function runCli(): Promise<void> {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = ExitCode.TOOL_ERROR;
  }

  await Promise.all([
    new Promise<void>((resolve) => process.stdout.write('', () => resolve())),
    new Promise<void>((resolve) => process.stderr.write('', () => resolve())),
  ]);
  process.exit(process.exitCode ?? ExitCode.SUCCESS);
}

class QuietPresenter implements ValidationPresenter {
  private notes: string[] = [];
  private failure: string | undefined;
  constructor(private readonly verboseToStderr = false) {}
  start(): void {}
  emit(): void {}
  note(message: string): void {
    this.notes.push(safeDiagnostic(message));
  }
  diagnostic(message: string): void {
    this.failure = safeDiagnostic(message);
  }
  finish(): void {
    if (this.verboseToStderr) {
      for (const note of this.notes) console.error(note);
      if (this.failure) console.error(this.failure);
    }
  }
  dispose(): void {}
  flush(outcome: RunOutcome, options: ValidateOptions): void {
    if (options.verbose) for (const note of this.notes) console.log(note);
    if (this.failure) console.error(this.failure);
    new ConsolePresenter({
      json: false,
      ...(options.verbose !== undefined ? { verbose: options.verbose } : {}),
      ...(options.ascii !== undefined ? { ascii: options.ascii } : {}),
    }).finish(outcome);
  }
}
