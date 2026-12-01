/**
 * contracts/types.ts
 *
 * A contract ready to run, independent of where it came from (a YAML file,
 * the OpenAPI generator, or Salesforce). The contract has already been parsed
 * by the shared zod schema.
 */

import type { Contract } from '../contract/schema.js';

export interface ResolvedContract {
  /** File path, or `<file> > <case name>` once cases exist. */
  id: string;
  caseName?: string;
  origin: { kind: 'files' | 'generate' | 'salesforce'; detail: string; recordId?: string };
  contract: Contract;
  /** Absolute path resolved the same way the file flow resolves `contract.spec`. */
  specPath: string;
  tags: string[];
  skipped?: string | true;
  warnings: string[];
}
