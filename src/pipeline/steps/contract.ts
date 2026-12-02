/**
 * Shared steps: read a contract file and check its shape.
 */

import { z } from 'zod';
import { loadYaml } from '../../config/yaml-loader.js';
import { ContractSchema, type Contract } from '../../contract/schema.js';
import type { ResolvedContract } from '../../contracts/types.js';
import type { ContractLoadedEvent } from '../events.js';
import { messageOf } from '../errors.js';
import type { Step } from '../runner.js';

/** The parts of the runtime config that contract validation reads. */
interface ContractSafetyConfig {
  safety?: { allowWriteMethods?: boolean };
  fixtures?: { requireLimit?: boolean };
}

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

/**
 * First contract phase. When a `ResolvedContract` is supplied (from the
 * generator or Salesforce) it is used directly; otherwise the file is read
 * exactly like `loadContract` does.
 */
export const provideContract: Step<
  'contract',
  ContractLoadedEvent,
  { contractFile: string; config?: ContractSafetyConfig; resolved?: ResolvedContract },
  { rawContract?: unknown; contract?: Contract; specPath?: string }
> = {
  phase: 'contract',
  detail: ({ contractFile }) => [`Reading ${contractFile}`],
  run: async (input, tools) => {
    if (input.resolved !== undefined) {
      return { contract: input.resolved.contract, specPath: input.resolved.specPath };
    }
    return loadContract.run({ contractFile: input.contractFile }, tools);
  },
  success: () => ['Contract file loaded'],
  failure: (error) => `Error loading contract file: ${messageOf(error)}`,
};

export const parseContract: Step<
  'contract-validation',
  ContractLoadedEvent,
  {
    contractFile: string;
    rawContract?: unknown;
    /** Already parsed by `ContractSchema`; supplied by `provideContract`. */
    contract?: Contract;
    config?: ContractSafetyConfig;
  },
  { contract: Contract }
> = {
  phase: 'contract-validation',
  detail: () => ['Checking required fields and method'],
  run: ({ rawContract, contract: provided, config }) => {
    const contract = provided ?? parseRawContract(rawContract);
    assertContractSafety(contract, config);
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

function parseRawContract(rawContract: unknown): Contract {
  const result = ContractSchema.safeParse(rawContract);
  if (!result.success) {
    throw new Error('Invalid contract configuration:\n' + z.prettifyError(result.error));
  }
  return result.data;
}

function assertContractSafety(contract: Contract, config?: ContractSafetyConfig): void {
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
}
