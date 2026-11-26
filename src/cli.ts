#!/usr/bin/env node
import { Command } from 'commander';
import { validateCommand, type ValidateOptions } from './commands/validate.js';
import { ExitCode } from './constants.js';
import { resolveUiMode } from './tui/terminal.js';
import { TuiPresenter } from './tui/index.js';
import 'dotenv/config';

export { ExitCode } from './constants.js';

const program = new Command();

// Exported error class used when a SOQL query returns zero records.
export class NoTestDataError extends Error {
  constructor(message: string) {
    super(message);
  }
}

program
  .name('api-lens')
  .description('Validate live Salesforce Apex REST endpoints against OpenAPI specifications.')
  .version('0.1.0')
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
  .argument('<contract-file>', 'Path to the contract YAML file')
  .option('-v, --verbose', 'Enable detailed logging (default: false)')
  .option('--json', 'Output results in JSON format (default: false)')
  .option('--no-ui', 'Disable the interactive terminal interface (default: enabled on TTY)')
  .option('--no-animation', 'Disable spinner and reveal animations (default: enabled on TTY)')
  .option('--no-color', 'Disable ANSI colours (default: enabled on TTY)')
  .option('--ascii', 'Use ASCII symbols instead of Unicode (default: auto-detected)')
  .option('--inspect', 'Browse validation errors interactively after a failure (default: false)')
  .addHelpText(
    'after',
    `
Examples:
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml --verbose --no-ui
  $ api-lens validate src/salesforce/contacts/contacts.v1.contract.yaml --json

Required environment variables (or .env):
  SF_CONSUMER_KEY   Connected / External Client App consumer key
  SF_USERNAME       Salesforce integration username
  SF_PRIVATE_KEY    RSA private key in PEM format
  SF_API_VERSION    Salesforce REST API version (e.g. 61.0)
  SF_LOGIN_URL      Optional login URL (default: https://test.salesforce.com)

Exit codes:
  0  All contract checks passed
  1  Response failed OpenAPI schema validation
  2  Tool error (invalid config, auth failure, missing test data, or network error)`
  )
  .action(async (contractFile: string, options) => {
    try {
      const colorDisabled = options.color === false;
      const mode = resolveUiMode({
        ui: options.ui !== false,
        json: options.json === true,
        colorDisabled,
        stdinIsTTY: process.stdin.isTTY === true,
        stdoutIsTTY: process.stdout.isTTY === true,
      });

      let presenter: TuiPresenter | undefined;
      if (mode.enabled) {
        try {
          presenter = new TuiPresenter({
            animation: options.animation !== false,
            inspect: options.inspect === true,
            verbose: options.verbose === true,
            colorDisabled,
            forceAscii: options.ascii === true,
          });
        } catch {
          // Fall back to plain output if the terminal cannot be initialised.
          presenter = undefined;
        }
      }

      const validateOptions: ValidateOptions = {
        verbose: options.verbose === true,
        json: options.json === true,
        ...(options.ascii === true ? { ascii: true } : {}),
        ...(presenter !== undefined ? { presenter } : {}),
      };

      await validateCommand(contractFile, validateOptions);
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = ExitCode.TOOL_ERROR;
    }
  });

// Only parse argv when this file is the entry point (not when imported in tests)
const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('cli.js') ||
    process.argv[1].endsWith('cli.ts') ||
    process.argv[1].endsWith('api-lens'));

if (isMain) {
  void program.parseAsync(process.argv);
}
