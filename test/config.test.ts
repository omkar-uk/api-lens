import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { ConfigSchema } from '../src/config/schema.js';

describe('configuration schema', () => {
  it('accepts the sample file and profile threshold partials', async () => {
    const sample = parse(await readFile(resolve('config.yaml'), 'utf8')) as unknown;
    expect(ConfigSchema.safeParse(sample).success).toBe(true);
    expect(
      ConfigSchema.safeParse({ schemaVersion: 1, profiles: { empty: { thresholds: {} } } }).success
    ).toBe(true);
    expect(
      ConfigSchema.safeParse({
        schemaVersion: 1,
        profiles: { partial: { thresholds: { responseTimeMs: { warn: 5 } } } },
      }).success
    ).toBe(true);
  });

  it('keeps the committed JSON Schema in sync with ConfigSchema', async () => {
    const committed = JSON.parse(
      await readFile(resolve('api-lens.schema.json'), 'utf8')
    ) as unknown;
    expect(committed).toEqual((await import('zod')).z.toJSONSchema(ConfigSchema, { io: 'input' }));
  });

  it('rejects unknown keys, wrong types, and inverted warning thresholds', () => {
    expect(ConfigSchema.safeParse({ schemaVersion: 1, org: { unknown: true } }).success).toBe(
      false
    );
    expect(ConfigSchema.safeParse({ schemaVersion: 1, run: { retries: 'many' } }).success).toBe(
      false
    );
    expect(
      ConfigSchema.safeParse({
        schemaVersion: 1,
        thresholds: { responseTimeMs: { warn: 10, fail: 5 } },
      }).success
    ).toBe(false);
  });
});
