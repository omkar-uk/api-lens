#!/usr/bin/env node
import { Command } from 'commander';
import { validateCommand, type ValidateOptions } from './commands/validate.js';
import { ExitCode } from './constants.js';
import { resolveUiMode } from './tui/terminal.js';
import { TuiPresenter } from './tui/index.js';
import 'dotenv/config';
import { resolveConfig } from './config/config-loader.js';
import { loadYaml } from './config/yaml-loader.js';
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
import { assertSfCliUsable } from './sfcli/session.js';
import { safeDiagnostic } from './report/sanitize.js';

export { ExitCode } from './constants.js';

const program = new Command();
const API_LENS_VERSION = '0.1.0';

const configCommand = program.command('config').description('Inspect and validate configuration.');
configCommand
  .command('show')
  .option('--json')
  .option('--config <path>')
  .option('--profile <name>')
  .option('--metrics', 'Show the resolved config with metrics enabled')
  .option('--no-metrics', 'Show the resolved config with metrics disabled')
  .action(async (options, command) => {
    try {
      const config = await resolveConfig({
        cwd: process.cwd(),
        flags: {
          config: options.config,
          profile: options.profile,
          metrics: command.getOptionValueSource('metrics') === 'cli' ? options.metrics : undefined,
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
        },
        env: process.env,
      });
      const settings: RuntimeConfig = config;
      const output = settings.output;
      const explicitJson = command.getOptionValueSource('json') === 'cli' && options.json === true;
      const machineStdout =
        explicitJson || (!output.reportFile && ['json', 'junit'].includes(String(output.format)));
      const contractsConfig = config.contracts;
      const files = contractFiles.length
        ? contractFiles.map((file) => resolve(process.cwd(), file))
        : await discoverContracts(contractsConfig);
      files.sort();
      if (files.length === 0)
        throw new Error('No contract files matched the configured include patterns.');
      const sfRunner = createSfRunner(config.metrics.sfCli.command);
      const sfPreflight = await assertSfCliUsable(config, sfRunner);
      const colorDisabled = output.color === false;
      const mode = resolveUiMode({
        ui:
          output.ui === true &&
          settings.output.format === 'auto' &&
          files.length === 1 &&
          settings.run.repeat === 1 &&
          settings.run.concurrency === 1,
        json: (output.format === 'json' || output.format === 'junit') && !output.reportFile,
        colorDisabled,
        stdinIsTTY: process.stdin.isTTY,
        stdoutIsTTY: process.stdout.isTTY,
      });

      let presenter: TuiPresenter | undefined;
      if (mode.enabled) {
        try {
          presenter = new TuiPresenter({
            animation: output.animation === true,
            inspect: output.inspect === true,
            verbose: output.verbose === true,
            colorDisabled,
            forceAscii: output.ascii === true,
          });
        } catch {
          // Fall back to plain output if the terminal cannot be initialised.
          presenter = undefined;
        }
      }

      const validateOptions: ValidateOptions = {
        config,
        verbose: settings.output.verbose,
        json: explicitJson || (output.format === 'json' && !output.reportFile),
        ...(settings.output.ascii ? { ascii: true } : {}),
        ...(presenter !== undefined && !machineStdout ? { presenter } : {}),
        sfRunner,
        ...(sfPreflight ? { sfPreflight } : {}),
      };
      let highest = 0;
      const outcomes: { name: string; outcome: RunOutcome }[] = [];
      const times = new Map<string, number[]>();
      const repetitions = settings.run.repeat;
      const jobs = files.flatMap((name) => Array.from({ length: repetitions }, () => ({ name })));
      const completed: { name: string; outcome: RunOutcome; quiet?: QuietPresenter }[] = [];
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
          const options = quiet ? { ...validateOptions, presenter: quiet } : validateOptions;
          const outcome = await validateCommand(job.name, options);
          completed[index] = { name: job.name, outcome, ...(quiet ? { quiet } : {}) };
          highest = Math.max(highest, outcome.exitCode);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(settings.run.concurrency, jobs.length) }, worker)
      );
      for (const item of completed)
        if (item) {
          if (item.quiet && !machineStdout) item.quiet.flush(item.outcome, validateOptions);
          outcomes.push({ name: item.name, outcome: item.outcome });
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
              : JSON.stringify(outcomes, null, 2)
        );
        if (settings.output.format === 'markdown')
          console.log(`Markdown report written to ${reportFile}`);
      }
      if (machineStdout)
        console.log(
          explicitJson || settings.output.format === 'json'
            ? JSON.stringify(
                outcomes.length === 1 && repetitions === 1 && outcomes[0]?.outcome.kind === 'report'
                  ? outcomes[0].outcome.report
                  : outcomes,
                null,
                2
              )
            : renderJUnit(outcomes)
        );
      if (!machineStdout && (files.length > 1 || repetitions > 1)) {
        const passed = outcomes.filter(
          ({ outcome }) => outcome.kind === 'report' && outcome.exitCode === 0
        ).length;
        const failed = outcomes.filter(({ outcome }) => outcome.exitCode === 1).length;
        const errors = outcomes.filter(({ outcome }) => outcome.exitCode === 2).length;
        const skipped = outcomes.filter(({ outcome }) => outcome.kind === 'skipped').length;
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
          `Summary: ${passed} passed, ${failed} failed, ${errors} errors, ${skipped} skipped${settings.metrics.enabled && metricSummary ? ` | Metrics: ${metricSummary}` : ''}`
        );
      }
      process.exitCode = highest || undefined;
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = ExitCode.TOOL_ERROR;
    }
  });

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
