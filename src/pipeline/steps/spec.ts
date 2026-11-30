/**
 * Shared steps: load the OpenAPI specification and confirm the route exists.
 */

import type { Contract } from '../../contract/schema.js';
import { loadOpenAPISpec } from '../../spec/loader.js';
import { validateRoute } from '../../validator/schema.js';
import { messageOf } from '../errors.js';
import type { Step } from '../runner.js';
import type { RuntimeConfig } from '../../config/resolve.js';
import type { ValidationError } from '../../report/index.js';

/** A fully dereferenced OpenAPI document. */
export type Spec = Awaited<ReturnType<typeof loadOpenAPISpec>>;

export const loadSpec: Step<
  'spec',
  never,
  { contract: Pick<Contract, 'spec'>; config: RuntimeConfig },
  { spec: Spec; specWarnings: ValidationError[] }
> = {
  phase: 'spec',
  detail: ({ contract }) => [`Resolving $ref pointers in ${contract.spec}`],
  run: async ({ contract, config }) => {
    const spec = await loadOpenAPISpec(contract.spec, config.validation.circularRefs);
    const circular = Boolean((spec as Spec & { __circularRefs?: boolean }).__circularRefs);
    return {
      spec,
      specWarnings: circular
        ? [
            {
              field: 'spec.$ref',
              category: 'schema',
              message: 'OpenAPI specification contains circular $ref references.',
            },
          ]
        : [],
    };
  },
  success: () => ['Specification loaded and dereferenced'],
  failure: (error, { contract }) =>
    `Error loading OpenAPI specification "${contract.spec}": ${messageOf(error)}`,
  afterRun: ({ spec }, { contract }, tools) => {
    tools.note(`Loaded OpenAPI spec: ${contract.spec}`);
    if ((spec as Spec & { __circularRefs?: boolean }).__circularRefs)
      tools.note('Warning: OpenAPI spec contains circular $ref references.');
  },
};

export const checkRoute: Step<
  'route',
  never,
  { contract: Pick<Contract, 'endpoint' | 'method'>; spec: Spec },
  object
> = {
  phase: 'route',
  detail: ({ contract }) => [`${contract.method} ${contract.endpoint}`],
  run: ({ contract, spec }) => {
    const route = validateRoute(spec, contract.endpoint, contract.method);
    if (!route.ok) throw new Error(route.message);
    return {};
  },
  success: () => ['Method and path documented in the specification'],
  failure: (error) => messageOf(error),
  outcomeMessage: (message) => `Error: ${message}`,
  afterRun: (_output, _input, tools) => {
    tools.note('Route pre-check passed.');
  },
};
