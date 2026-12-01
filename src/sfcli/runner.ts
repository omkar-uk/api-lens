import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets, safeDiagnostic } from '../report/sanitize.js';

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 12 * 1024 * 1024;

export interface SfJsonResult {
  status: number;
  result?: unknown;
  name?: string;
  message?: string;
  exitCode?: number;
}

export interface SfRunner {
  run(
    args: string[],
    opts: { env?: Record<string, string>; timeoutMs: number }
  ): Promise<SfJsonResult>;
}

export class SfCliError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly cliName?: string,
    readonly exitCode?: number
  ) {
    super(redactSecrets(message));
    this.name = 'SfCliError';
  }
}

export const SF_COMMAND_ENV: Readonly<Record<string, string>> = {
  SF_DISABLE_TELEMETRY: 'true',
  SF_SKIP_NEW_VERSION_CHECK: 'true',
  SF_AUTOUPDATE_DISABLE: 'true',
  NO_COLOR: '1',
};
// Verified by `sf org login access-token --help` on Salesforce CLI 2.156.8.
export const SF_ACCESS_TOKEN_ENV = 'SF_ACCESS_TOKEN';
// The installed plugin-auth implementation also accepts this legacy alias.
export const SFDX_ACCESS_TOKEN_ENV = 'SFDX_ACCESS_TOKEN';

export function createSfRunner(command = 'sf'): SfRunner {
  return {
    async run(args, opts) {
      const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
      const env = {
        ...process.env,
        ...SF_COMMAND_ENV,
        ...(opts.env ?? {}),
      };
      const { executable, prefixArgs } = await resolveExecutable(command);
      let stdout: string;
      let stderr: string;
      try {
        ({ stdout, stderr } = await execFileAsync(executable, [...prefixArgs, ...args], {
          env,
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          encoding: 'utf8',
        }));
      } catch (error) {
        const details = error as NodeJS.ErrnoException & {
          stdout?: string;
          stderr?: string;
          killed?: boolean;
        };
        const envelope = parseEnvelope(details.stdout ?? '');
        const safeStderr =
          args[0] === 'apex' && args.includes('log')
            ? ''
            : safeDiagnostic(details.stderr ?? '')
                .trim()
                .slice(0, 500);
        const safeMessage = envelope?.message
          ? redactSecrets(envelope.message)
          : details.code === 'ENOENT'
            ? 'Salesforce CLI executable was not found.'
            : details.killed || details.code === 'ETIMEDOUT'
              ? `Salesforce CLI command timed out after ${timeoutMs} ms.`
              : safeStderr
                ? `Salesforce CLI command failed: ${safeStderr}`
                : `Salesforce CLI command failed${details.code ? ` (${details.code})` : ''}.`;
        throw new SfCliError(safeMessage, details.code, envelope?.name, envelope?.exitCode);
      }

      if (args.includes('--version')) {
        return { status: 0, result: redactSecrets(stdout.trim() || stderr.trim()) };
      }

      const envelope = parseEnvelope(stdout);
      if (!envelope) {
        // Do not include raw stdout/stderr: either can contain credentials or log bodies.
        throw new SfCliError('Salesforce CLI returned an invalid JSON response.');
      }
      if (envelope.status !== 0) {
        const message = envelope.message
          ? redactSecrets(envelope.message)
          : `Salesforce CLI command failed${envelope.name ? ` (${envelope.name})` : ''}.`;
        throw new SfCliError(message, undefined, envelope.name, envelope.exitCode);
      }
      // Successful CLI stderr is intentionally discarded after redaction.
      void redactSecrets(stderr);
      return envelope;
    },
  };
}

function parseEnvelope(value: string): SfJsonResult | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const envelope = parsed as Record<string, unknown>;
    if (typeof envelope['status'] !== 'number') return undefined;
    return {
      status: envelope['status'],
      ...(Object.hasOwn(envelope, 'result') ? { result: envelope['result'] } : {}),
      ...(typeof envelope['name'] === 'string' ? { name: envelope['name'] } : {}),
      ...(typeof envelope['message'] === 'string'
        ? { message: redactSecrets(envelope['message']) }
        : {}),
      ...(typeof envelope['exitCode'] === 'number' ? { exitCode: envelope['exitCode'] } : {}),
    };
  } catch {
    return undefined;
  }
}

interface ResolvedExecutable {
  executable: string;
  prefixArgs: string[];
}

async function resolveExecutable(command: string): Promise<ResolvedExecutable> {
  if (process.platform !== 'win32') return { executable: command, prefixArgs: [] };
  if (
    extname(command).toLowerCase() === '.cmd' &&
    !command.includes('/') &&
    !command.includes('\\')
  ) {
    const where = await execFileAsync('where.exe', [command], {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf8',
    }).catch(() => undefined);
    const located = where?.stdout
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value.length > 0 && extname(value).toLowerCase() === '.cmd');
    if (located) return resolveExecutable(located);
  }
  if (!extname(command)) {
    const where = await execFileAsync('where.exe', [command], {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf8',
    }).catch(() => undefined);
    const located = where?.stdout
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value.length > 0 && extname(value).toLowerCase() === '.cmd');
    if (located) return resolveExecutable(located);
    if (where?.stdout.trim())
      return { executable: where.stdout.trim().split(/\r?\n/)[0] ?? command, prefixArgs: [] };
    return { executable: command, prefixArgs: [] };
  }
  if (extname(command).toLowerCase() !== '.cmd') return { executable: command, prefixArgs: [] };

  // Windows cannot execute .cmd files through execFile without a shell. Resolve
  // the npm/pnpm shim to its JavaScript entry point and invoke Node directly.
  const shim = resolve(command);
  if (basename(shim).toLowerCase() !== 'sf.cmd')
    throw new SfCliError(
      'The configured Salesforce CLI command must resolve to sf.cmd on Windows.'
    );
  const candidates = [
    join(dirname(shim), 'node_modules', '@salesforce', 'cli', 'bin', 'run.js'),
    join(dirname(dirname(shim)), 'node_modules', '@salesforce', 'cli', 'bin', 'run.js'),
  ];
  for (const candidate of candidates)
    try {
      await access(candidate);
      return { executable: process.execPath, prefixArgs: [candidate] };
    } catch {
      // Try the next location.
    }

  const contents = await readFile(shim, 'utf8').catch(() => '');
  const match = contents.match(/(?:%~?dp0%?)[\\/]?([^\r\n"']*?\.js)/i);
  if (match?.[1]) {
    const entry = resolve(dirname(shim), match[1].replaceAll('\\', '/'));
    try {
      await access(entry);
      return { executable: process.execPath, prefixArgs: [entry] };
    } catch {
      // Fall through to a safe, actionable error.
    }
  }
  throw new SfCliError('Could not resolve the Salesforce CLI Windows shim without a shell.');
}

export function isSfMissing(error: unknown): boolean {
  return error instanceof SfCliError && error.code === 'ENOENT';
}

export function sfInstallHint(): string {
  return 'Install Salesforce CLI from https://developer.salesforce.com/tools/salesforcecli, then retry.';
}
