import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import prettier from 'prettier';
import { ConfigSchema } from './config/schema.js';

const schema = z.toJSONSchema(ConfigSchema, { io: 'input' });
await writeFile(
  resolve(process.cwd(), 'api-lens.schema.json'),
  await prettier.format(`${JSON.stringify(schema)}\n`, { parser: 'json' })
);
