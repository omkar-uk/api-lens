#!/usr/bin/env node
import { Command } from 'commander';
import { validateCommand } from './commands/validate.js';

const program = new Command();

program
  .name('api-lens')
  .description('Validate live Salesforce Apex REST endpoints against OpenAPI specifications.')
  .version('0.1.0');

program
  .command('validate')
  .description('Validate an Apex REST endpoint against its OpenAPI contract.')
  .argument('<openapi-spec>', 'Path to the OpenAPI specification file')
  .option('-v, --verbose', 'Enable detailed logging')
  .option('--json', 'Output results in JSON format')
  .action(async (contractFile: string, options) => {
    try {
      await validateCommand(contractFile, options);
    } catch (error) {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 2;
    }
  });

program.parseAsync(process.argv);
