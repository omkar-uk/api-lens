import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const CLI_ENTRY = resolve(process.cwd(), 'src/cli.ts');
const TSX_BIN = resolve(process.cwd(), 'node_modules/.bin/tsx');

async function runHelp(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(TSX_BIN, [CLI_ENTRY, ...args], {
    cwd: process.cwd(),
  });
  return stdout;
}

describe('CLI --help', () => {
  it('shows description and usage examples for root --help', async () => {
    const out = await runHelp(['--help']);
    expect(out).toContain('Validate live Salesforce Apex REST endpoints');
    expect(out).toContain('Examples:');
    expect(out).toContain('api-lens validate');
    expect(out).toContain('Exit codes:');
  }, 15_000);

  it('shows description, flag defaults, env vars, and examples for validate --help', async () => {
    const out = await runHelp(['validate', '--help']);
    expect(out).toContain('Validate an Apex REST endpoint against its OpenAPI contract.');
    expect(out).toContain('(default:');
    expect(out).toContain('Examples:');
    expect(out).toContain('SF_CONSUMER_KEY');
    expect(out).toContain('SF_API_VERSION');
    expect(out).toContain('Exit codes:');
  }, 15_000);
});
