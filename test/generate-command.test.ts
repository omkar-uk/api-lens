import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runGenerateCommand } from '../src/commands/generate.js';

const SPEC = `openapi: 3.0.3
info: { title: t, version: '1' }
paths:
  /services/apexrest/contacts/{contactId}:
    get:
      operationId: getContact
      responses: { '200': { description: ok } }
  /services/apexrest/orders/{orderId}:
    get:
      operationId: getOrder
      responses: { '200': { description: ok } }
`;

async function project(config?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'api-lens-gen-'));
  await mkdir(join(dir, 'specs'));
  await writeFile(join(dir, 'specs/api.yaml'), SPEC);
  await writeFile(join(dir, 'specs/get.contract.yaml'), 'endpoint: /x\n');
  await writeFile(
    join(dir, 'config.yaml'),
    config ??
      `schemaVersion: 1
generate:
  specs: [specs]
  outDir: out
  fixtureDefaults:
    contactId: { soql: "SELECT Id FROM Contact LIMIT 1", field: Id }
`
  );
  return dir;
}

async function run(
  dir: string,
  options: Parameters<typeof runGenerateCommand>[0] extends infer O ? Partial<O> : never
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runGenerateCommand({
    cwd: dir,
    env: {},
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    ...options,
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('api-lens generate', () => {
  it('writes contracts, reports untested operations and skips non-spec files', async () => {
    const dir = await project();
    const result = await run(dir, {});
    expect(result.code).toBe(0);
    expect(await readdir(join(dir, 'out'))).toEqual(['generated-getcontact.contract.yaml']);
    expect(result.out).toMatch(/created\s+out\/generated-getcontact/);
    expect(result.out).toMatch(/untested\s+getOrder/);
    expect(result.out).toMatch(/not-a-spec\s+specs\/get\.contract\.yaml/);
  });

  it('writes nothing with --dry-run', async () => {
    const dir = await project();
    const result = await run(dir, { dryRun: true });
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/would-create/);
    await expect(readdir(join(dir, 'out'))).rejects.toThrow();
  });

  it('keeps existing files unless --overwrite is passed', async () => {
    const dir = await project();
    await run(dir, {});
    expect((await run(dir, {})).out).toMatch(/skipped-existing/);
    expect((await run(dir, { overwrite: true })).out).toMatch(/created/);
  });

  it('exits 2 for a missing spec, a missing setting and an unknown key', async () => {
    const dir = await project();
    expect((await run(dir, { spec: ['nope.yaml'] })).code).toBe(2);
    const empty = await project('schemaVersion: 1\n');
    const missing = await run(empty, {});
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/generate\.specs/);
    const bad = await project('schemaVersion: 1\ngenerate: { spec: specs }\n');
    expect((await run(bad, {})).code).toBe(2);
  });

  it('accepts --spec and --out from the command line', async () => {
    const dir = await project(
      'schemaVersion: 1\ngenerate:\n  fixtureDefaults:\n    contactId: { soql: "SELECT Id FROM Contact LIMIT 1", field: Id }\n'
    );
    const result = await run(dir, { spec: ['specs'], out: 'elsewhere' });
    expect(result.code).toBe(0);
    expect(await readdir(join(dir, 'elsewhere'))).toEqual(['generated-getcontact.contract.yaml']);
  });
});
