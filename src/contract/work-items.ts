/**
 * contract/work-items.ts
 *
 * Turns contract files into the units of work the validator runs.
 *
 * A contract without `cases`/`table` produces exactly one item whose id is the
 * file path, so existing output stays unchanged. A contract with cases produces
 * one item per expanded case. Files that cannot be loaded are left to the normal
 * validation pipeline (so its diagnostics stay byte-identical); expansion errors
 * become a tool error for that file only.
 */

import { relative, resolve } from 'node:path';
import type { RuntimeConfig } from '../config/resolve.js';
import { loadYaml } from '../config/yaml-loader.js';
import { buildContractsFromSpec } from '../contract/generate.js';
import { discoverSpecFiles } from '../contract/spec-files.js';
import { loadOpenAPISpec } from '../spec/loader.js';
import { ContractSchema, type Contract } from '../contract/schema.js';
import { loadContractTableFile } from '../contract/csv.js';
import { expandContract } from '../contract/expand.js';
import { loadSalesforceContracts, type FetchPage } from '../contract/salesforce-source.js';
import type { SessionHolder } from '../contract/session.js';
import { writeContracts, type ContractToWrite, type WriteResult } from '../contract/writer.js';
import type { ResolvedContract } from '../contract/types.js';

export interface ContractWorkItem {
  /** Display id: the file path, or `<file> > <case name>`. */
  name: string;
  resolved?: ResolvedContract;
  /** File to hand to the normal pipeline when loading/parsing failed here. */
  fallbackFile?: string;
  /** Precomputed tool error (for example a contract expansion failure). */
  error?: string;
}

/** Which spec operations got a contract and which did not (generate source only). */
export interface CoverageSummary {
  /** Operations that matched `generate.methods` / `include` / `exclude`. */
  total: number;
  /** Operations that produced at least one contract. */
  tested: number;
  untested: { operation: string; reason: string }[];
}

export interface GeneratedWorkItems {
  items: ContractWorkItem[];
  coverage: CoverageSummary;
  /** Files found while scanning `generate.specs` that are not OpenAPI documents. */
  notSpecs: string[];
}

export interface CaseFilters {
  cases: readonly string[];
  tags: readonly string[];
}

export interface FilteredWorkItems {
  items: ContractWorkItem[];
  matchedCases: number;
  availableCases: string[];
  availableTags: string[];
}

/** Builds one work item per case for every contract file. */
export async function buildContractWorkItems(
  files: readonly string[]
): Promise<ContractWorkItem[]> {
  const items: ContractWorkItem[] = [];

  for (const file of files) {
    let contract: Contract;
    try {
      contract = ContractSchema.parse(await loadYaml<unknown>(file));
    } catch {
      // Let validateCommand reproduce the existing load/parse diagnostics.
      items.push({ name: file, fallbackFile: file });
      continue;
    }

    let expanded;
    try {
      const prepared = await loadContractTableFile(contract, file);
      expanded = expandContract(prepared);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      items.push({ name: file, error: `Error expanding contract cases: ${message}` });
      continue;
    }

    const singleDefault = (contract.cases?.length ?? 0) === 0 && contract.table === undefined;

    for (const testCase of expanded) {
      const caseName = singleDefault ? undefined : testCase.name;
      const name = caseName === undefined ? file : `${file} > ${caseName}`;
      const resolved: ResolvedContract = {
        id: name,
        ...(caseName !== undefined ? { caseName } : {}),
        origin: { kind: 'files', detail: file },
        contract: testCase.contract,
        specPath: resolve(process.cwd(), testCase.contract.spec),
        tags: [...testCase.tags],
        ...(testCase.skipped !== undefined ? { skipped: testCase.skipped } : {}),
        warnings: [],
      };
      items.push({ name, resolved });
    }
  }

  return items;
}

/**
 * Builds work items from the OpenAPI specifications in `generate.specs`
 * (`contracts.source: generate`). Contracts exist only in memory; nothing is
 * written. Spec, discovery and generation problems are thrown as tool errors.
 */
export async function buildGeneratedWorkItems(
  config: Pick<RuntimeConfig, 'generate' | 'safety' | 'validation'>,
  baseDir: string
): Promise<GeneratedWorkItems> {
  const { generate } = config;
  if (generate.specs === undefined)
    throw new Error('generate.specs is required when contracts.source includes "generate".');

  const { files, skipped } = await discoverSpecFiles(generate.specs, baseDir);
  const items: ContractWorkItem[] = [];
  const untested: CoverageSummary['untested'] = [];
  const testedOperations = new Set<string>();

  for (const specPath of files) {
    const spec = await loadOpenAPISpec(specPath, config.validation.circularRefs);
    const result = buildContractsFromSpec(spec, specPath, generate, config.safety);
    for (const resolved of result.contracts) {
      testedOperations.add(`${specPath}\0${resolved.origin.detail}`);
      items.push({ name: resolved.id, resolved });
    }
    untested.push(...result.untested);
  }

  return {
    items,
    coverage: {
      total: testedOperations.size + untested.length,
      tested: testedOperations.size,
      untested,
    },
    notSpecs: skipped.map((entry) => entry.file),
  };
}

export interface SalesforceWorkItems {
  items: ContractWorkItem[];
  /** Non-fatal problems (skipped rows, empty result with `onEmpty: warn`). */
  warnings: string[];
}

/**
 * Builds work items from the Salesforce-hosted test cases
 * (`contracts.source: salesforce`). Rows that cannot become contracts and
 * `onInvalidRow: error` apply become tool-error items for that row only;
 * fetch, session and `onEmpty: error` problems are thrown.
 */
export async function buildSalesforceWorkItems(
  config: Pick<RuntimeConfig, 'testCases' | 'generate' | 'fixtures' | 'org' | 'run'>,
  deps: {
    sessionHolder: SessionHolder;
    baseDir: string;
    /** Directory spec paths from rows must stay inside. Defaults to the cwd. */
    cwd?: string;
    fetchPage?: FetchPage;
    onNote?: (message: string) => void;
  }
): Promise<SalesforceWorkItems> {
  const defaultSpec = await singleConfiguredSpec(
    config.generate.specs,
    deps.baseDir,
    deps.cwd ?? process.cwd()
  );
  const conversion = await loadSalesforceContracts({
    config,
    sessionHolder: deps.sessionHolder,
    ...(defaultSpec !== undefined ? { defaultSpec } : {}),
    ...(deps.cwd !== undefined ? { cwd: deps.cwd } : {}),
    ...(deps.fetchPage !== undefined ? { fetchPage: deps.fetchPage } : {}),
    ...(deps.onNote !== undefined ? { onNote: deps.onNote } : {}),
  });
  const items: ContractWorkItem[] = [
    ...conversion.contracts.map((resolved) => ({ name: resolved.id, resolved })),
    ...conversion.failures.map((failure) => ({
      name: failure.id,
      error: failure.message,
    })),
  ];
  return { items, warnings: conversion.warnings };
}

/**
 * Writes the contracts that came from Salesforce to `outDir` with the contract
 * writer (same path-safety as `api-lens generate`). Existing files are
 * replaced: the org is the source of truth. A row's tags are saved as a single
 * named case so `--case` and `--tag` keep working on the saved files.
 */
export async function saveSalesforceContracts(
  items: readonly ContractWorkItem[],
  outDir: string
): Promise<WriteResult[]> {
  const toSave: ContractToWrite[] = items.flatMap(({ resolved }) =>
    resolved?.origin.kind === 'salesforce'
      ? [
          {
            id: resolved.id,
            contract:
              resolved.tags.length > 0 && resolved.caseName !== undefined
                ? {
                    ...resolved.contract,
                    cases: [{ name: resolved.caseName, tags: resolved.tags }],
                  }
                : resolved.contract,
          },
        ]
      : []
  );
  return toSave.length === 0 ? [] : writeContracts(outDir, toSave, { overwrite: true });
}

/** The one OpenAPI file `generate.specs` names, or undefined when there is not exactly one. */
async function singleConfiguredSpec(
  specs: RuntimeConfig['generate']['specs'],
  baseDir: string,
  cwd: string
): Promise<string | undefined> {
  if (specs === undefined) return undefined;
  const entries = typeof specs === 'string' ? [specs] : specs;
  if (entries.length !== 1) return undefined;
  try {
    const { files } = await discoverSpecFiles(specs, baseDir);
    const [only] = files;
    return files.length === 1 && only !== undefined
      ? relative(cwd, only).split('\\').join('/')
      : undefined;
  } catch {
    return undefined;
  }
}

/** Duplicate ids would make results ambiguous, so they are an error. */
export function assertUniqueContractIds(items: readonly ContractWorkItem[]): void {
  const seen = new Map<string, string>();
  for (const item of items) {
    const origin = item.resolved
      ? `${item.resolved.origin.kind}: ${item.resolved.origin.detail}`
      : 'files';
    const previous = seen.get(item.name);
    if (previous !== undefined)
      throw new Error(
        `Duplicate contract id "${item.name}" (${previous} and ${origin}). ` +
          'Contract ids must be unique; give the operations distinct operationIds or narrow generate.include.'
      );
    seen.set(item.name, origin);
  }
}

/** Exit code contribution of untested operations: 1 only when `failOnUntested` is on. */
export function untestedExitCode(
  coverage: CoverageSummary | undefined,
  failOnUntested: boolean
): number {
  return coverage !== undefined && failOnUntested && coverage.untested.length > 0 ? 1 : 0;
}

/** Applies `--case` / `--tag` filters, case-insensitively. */
export function filterContractWorkItems(
  items: readonly ContractWorkItem[],
  filters: CaseFilters
): FilteredWorkItems {
  const active = filters.cases.length > 0 || filters.tags.length > 0;
  const availableCases = unique(
    items.flatMap((item) => (item.resolved?.caseName !== undefined ? [item.resolved.caseName] : []))
  );
  const availableTags = unique(items.flatMap((item) => item.resolved?.tags ?? []));

  if (!active) {
    return {
      items: [...items],
      matchedCases: items.filter((item) => item.resolved !== undefined).length,
      availableCases,
      availableTags,
    };
  }

  const matched = items.filter(
    (item) => item.resolved !== undefined && matchesFilters(item.resolved, filters)
  );
  // Load/parse/expansion errors are independent of case filters: keep them so
  // a broken file is never silently ignored just because a filter is active.
  const others = items.filter((item) => item.resolved === undefined);

  return {
    items: [...matched, ...others],
    matchedCases: matched.length,
    availableCases,
    availableTags,
  };
}

function matchesFilters(resolved: ResolvedContract, filters: CaseFilters): boolean {
  const caseOk =
    filters.cases.length === 0 ||
    (resolved.caseName !== undefined &&
      filters.cases.some((name) => name.toLowerCase() === resolved.caseName!.toLowerCase()));
  const tagOk =
    filters.tags.length === 0 ||
    filters.tags.some((tag) =>
      resolved.tags.some((candidate) => candidate.toLowerCase() === tag.toLowerCase())
    );
  return caseOk && tagOk;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
