/**
 * Shared steps: read a contract file and check its shape.
 */

import { z } from 'zod';
import { loadYaml } from '../../config/yaml-loader.js';
import { ContractSchema, type Contract } from '../../contract/schema.js';
import type { ContractLoadedEvent } from '../events.js';
import { messageOf } from '../errors.js';
import type { Step } from '../runner.js';

export const loadContract: Step<
  'contract',
  never,
  { contractFile: string },
  { rawContract: unknown }
> = {
  phase: 'contract',
  detail: ({ contractFile }) => [`Reading ${contractFile}`],
  run: async ({ contractFile }) => ({ rawContract: await loadYaml<unknown>(contractFile) }),
  success: () => ['Contract file loaded'],
  failure: (error) => `Error loading contract file: ${messageOf(error)}`,
};

export const parseContract: Step<
  'contract-validation',
  ContractLoadedEvent,
  {
    contractFile: string;
    rawContract: unknown;
    config?: { safety?: { allowWriteMethods?: boolean }; fixtures?: { requireLimit?: boolean } };
  },
  { contract: Contract }
> = {
  phase: 'contract-validation',
  detail: () => ['Checking required fields and method'],
  run: ({ rawContract, config }) => {
    const result = ContractSchema.safeParse(rawContract);
    if (!result.success) {
      throw new Error('Invalid contract configuration:\n' + z.prettifyError(result.error));
    }
    const contract = result.data;
    if (
      ['POST', 'PUT', 'DELETE'].includes(contract.method) &&
      config?.safety?.allowWriteMethods !== true
    )
      throw new Error(
        `Write method ${contract.method} is disabled. Set safety.allowWriteMethods: true to enable it.`
      );
    if (config?.fixtures?.requireLimit !== false)
      for (const [name, fixture] of Object.entries(contract.fixtures))
        if (!/\bLIMIT\s+\d+/i.test(fixture.soql))
          throw new Error(`Fixture "${name}" must include a LIMIT clause.`);
    return { contract };
  },
  success: () => ['Configuration valid'],
  failure: (error) => messageOf(error),
  afterRun: ({ contract }, { contractFile }, tools) => {
    tools.note(`Loading contract: ${contractFile}`);
    tools.note(`Endpoint: ${contract.method} ${contract.endpoint}`);
    tools.emit({
      type: 'contract:loaded',
      contract: {
        contractFile,
        specFile: contract.spec,
        endpoint: contract.endpoint,
        method: contract.method,
        fixtureCount: Object.keys(contract.fixtures).length,
        hasBody: contract.body !== undefined,
      },
    });
  },
};
