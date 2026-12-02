/**
 * commands/work-list.ts
 *
 * Turns contract files into the units of work the validator runs.
 *
 * A contract without `cases`/`table` produces exactly one item whose id is the
 * file path, so existing output stays unchanged. A contract with cases produces
 * one item per expanded case. Files that cannot be loaded are left to the normal
 * validation pipeline (so its diagnostics stay byte-identical); expansion errors
 * become a tool error for that file only.
 */

import { resolve } from 'node:path';
import { loadYaml } from '../config/yaml-loader.js';
import { ContractSchema, type Contract } from '../contract/schema.js';
import { ContractExpansionError, expandContract } from '../contract/expand.js';
import type { ResolvedContract } from '../contracts/types.js';

export interface ContractWorkItem {
  /** Display id: the file path, or `<file> > <case name>`. */
  name: string;
  resolved?: ResolvedContract;
  /** File to hand to the normal pipeline when loading/parsing failed here. */
  fallbackFile?: string;
  /** Precomputed tool error (for example a contract expansion failure). */
  error?: string;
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
      expanded = expandContract(contract);
    } catch (error) {
      const message =
        error instanceof ContractExpansionError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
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
