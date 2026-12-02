/**
 * contract/expand.ts
 *
 * Pure function that expands a Contract with `cases` and/or `table` into
 * individual single-body ExpandedCase items.
 */

import type { Contract } from './schema.js';

type CellValue = string | number | boolean | null;
type CaseItem = NonNullable<Contract['cases']>[number];

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const SPECIAL_TABLE_COLUMNS = new Set(['name', 'expectedStatus', 'tags']);
const ARRAY_INDEX_RE = /^(0|[1-9]\d*)$/;
const EXACT_PLACEHOLDER_RE = /^\$\{([^}]*)\}$/;
const TEMPLATE_TOKEN_RE = /\$\$\{|\$\{([^}]*)\}/g;

export interface ExpandedCase {
  id: string;
  name: string;
  skipped?: string | true;
  tags: string[];
  contract: Contract;
}

export class ContractExpansionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContractExpansionError';
  }
}

/**
 * Expands a contract into one or more single-body test cases.
 * Contracts without `cases` or `table` yield a single `default` case.
 */
export function expandContract(contract: Contract): ExpandedCase[] {
  const cases = contract.cases ?? [];
  const table = contract.table;

  if (cases.length === 0 && table === undefined) {
    return [
      {
        id: 'default',
        name: 'default',
        tags: [],
        contract: stripCasesAndTable(contract),
      },
    ];
  }

  const expanded: ExpandedCase[] = [];
  const seenNames = new Set<string>();

  if (table === undefined) {
    for (const caseItem of cases) {
      registerUniqueName(seenNames, caseItem.name);
      expanded.push(expandExplicitCase(contract, caseItem));
    }
    return expanded;
  }

  // A table supplies template values. Explicit cases are templates too, so
  // expand each one per row; otherwise placeholders in the base body or in
  // patch.set would be sent literally.
  const rows = prepareTableRows(table);
  for (const caseItem of cases) {
    registerUniqueName(seenNames, caseItem.name);
    if (rows.length === 1) {
      expanded.push(expandExplicitCase(contract, caseItem, rows[0]!.templateVars));
      continue;
    }
    for (const row of rows) {
      const name = `${caseItem.name} [${row.name}]`;
      registerUniqueName(seenNames, name);
      expanded.push(expandExplicitCase(contract, caseItem, row.templateVars, name));
    }
  }

  expanded.push(...expandTableRows(contract, rows, seenNames));
  return expanded;
}

function stripCasesAndTable(contract: Contract): Contract {
  const copy = { ...contract };
  delete copy.cases;
  delete copy.table;
  return copy;
}

function registerUniqueName(seenNames: Set<string>, name: string): void {
  const key = name.toLowerCase();
  if (seenNames.has(key)) {
    throw new ContractExpansionError(`Duplicate case name: "${name}"`);
  }
  seenNames.add(key);
}

function expandExplicitCase(
  baseContract: Contract,
  caseItem: CaseItem,
  templateVars?: Map<string, CellValue>,
  name: string = caseItem.name
): ExpandedCase {
  if (caseItem.body !== undefined && caseItem.patch !== undefined) {
    throw new ContractExpansionError(`Case "${caseItem.name}" cannot specify both body and patch`);
  }

  let nextBody: Record<string, unknown> | undefined;
  let hasBodyOverride = false;

  if (caseItem.body !== undefined) {
    nextBody = structuredClone(caseItem.body);
    if (templateVars !== undefined) {
      nextBody = templateValue(nextBody, templateVars) as Record<string, unknown>;
    }
    hasBodyOverride = true;
  } else if (caseItem.patch !== undefined) {
    const clonedBase = baseContract.body !== undefined ? structuredClone(baseContract.body) : {};
    nextBody = applyPatch(clonedBase, caseItem.patch);
    // Template after patching so both base-body placeholders and patch.set
    // values are filled. Keys (patch paths) stay untouched.
    if (templateVars !== undefined) {
      nextBody = templateValue(nextBody, templateVars) as Record<string, unknown>;
    }
    hasBodyOverride = true;
  } else if (templateVars !== undefined && baseContract.body !== undefined) {
    // No case-level body or patch: template the inherited base body.
    nextBody = templateValue(baseContract.body, templateVars) as Record<string, unknown>;
    hasBodyOverride = true;
  }

  const caseContract = buildCaseContract(baseContract, {
    body: nextBody,
    hasBodyOverride,
    fixtures: caseItem.fixtures,
    expectedStatus: caseItem.expectedStatus,
    validation: caseItem.validation,
    thresholds: caseItem.thresholds,
  });

  // Without a table there are no values to substitute. Resolve `$${` escapes
  // and fail clearly on any `${col}` left in an explicit case instead of
  // sending the placeholder literally.
  if (templateVars === undefined && caseContract.body !== undefined) {
    try {
      caseContract.body = templateValue(caseContract.body, new Map()) as Record<string, unknown>;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ContractExpansionError(
        `Case "${caseItem.name}": ${detail}. \${column} placeholders are only filled for table rows; use a literal value in body or patch.set.`
      );
    }
  }

  const result: ExpandedCase = {
    id: name,
    name,
    tags: [...(caseItem.tags ?? [])],
    contract: caseContract,
  };
  if (caseItem.skip !== undefined) {
    result.skipped = caseItem.skip;
  }
  return result;
}

interface TableRow {
  name: string;
  expectedStatus: number | undefined;
  tags: string[];
  templateVars: Map<string, CellValue>;
}

function prepareTableRows(table: NonNullable<Contract['table']>): TableRow[] {
  if (table.rows === undefined) {
    throw new ContractExpansionError(
      'Table has no rows; table.file must be loaded before expansion'
    );
  }
  if (table.columns === undefined) {
    throw new ContractExpansionError('Table has no columns');
  }

  const columns = table.columns;
  const seenCols = new Set<string>();
  for (const col of columns) {
    if (seenCols.has(col)) {
      throw new ContractExpansionError(`Duplicate table column: "${col}"`);
    }
    seenCols.add(col);
  }

  const results: TableRow[] = [];

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i]!;
    if (row.length !== columns.length) {
      throw new ContractExpansionError(
        `Table row ${i + 1} has ${row.length} cells, expected ${columns.length}`
      );
    }

    const rowMap = new Map<string, CellValue>();
    for (let c = 0; c < columns.length; c++) {
      rowMap.set(columns[c]!, row[c]!);
    }

    const templateVars = new Map<string, CellValue>();
    for (const [col, val] of rowMap) {
      if (!SPECIAL_TABLE_COLUMNS.has(col)) {
        templateVars.set(col, val);
      }
    }

    results.push({
      name: resolveRowName(rowMap.get('name'), i),
      expectedStatus: rowMap.has('expectedStatus')
        ? parseRowExpectedStatus(rowMap.get('expectedStatus'), i)
        : undefined,
      tags: rowMap.has('tags') ? parseRowTags(rowMap.get('tags'), i) : [],
      templateVars,
    });
  }

  return results;
}

function expandTableRows(
  baseContract: Contract,
  rows: readonly TableRow[],
  seenNames: Set<string>
): ExpandedCase[] {
  const results: ExpandedCase[] = [];

  for (const row of rows) {
    registerUniqueName(seenNames, row.name);

    let nextBody: Record<string, unknown> | undefined;
    let hasBodyOverride = false;
    if (baseContract.body !== undefined) {
      nextBody = templateValue(baseContract.body, row.templateVars) as Record<string, unknown>;
      hasBodyOverride = true;
    }

    const caseContract = buildCaseContract(baseContract, {
      body: nextBody,
      hasBodyOverride,
      expectedStatus: row.expectedStatus,
    });

    results.push({
      id: row.name,
      name: row.name,
      tags: row.tags,
      contract: caseContract,
    });
  }

  return results;
}

function resolveRowName(cell: CellValue | undefined, rowIndex: number): string {
  if (cell === undefined || cell === null) {
    return `row ${rowIndex + 1}`;
  }
  const str = String(cell).trim();
  return str.length > 0 ? str : `row ${rowIndex + 1}`;
}

function parseRowExpectedStatus(cell: CellValue | undefined, rowIndex: number): number | undefined {
  if (cell === undefined || cell === null) {
    return undefined;
  }
  if (typeof cell === 'number') {
    if (!Number.isInteger(cell)) {
      throw new ContractExpansionError(
        `Invalid expectedStatus in table row ${rowIndex + 1}: ${String(cell)}`
      );
    }
    return cell;
  }
  if (typeof cell === 'string') {
    const trimmed = cell.trim();
    if (trimmed === '') {
      return undefined;
    }
    if (!/^-?\d+$/.test(trimmed)) {
      throw new ContractExpansionError(
        `Invalid expectedStatus in table row ${rowIndex + 1}: "${cell}"`
      );
    }
    return Number(trimmed);
  }
  throw new ContractExpansionError(
    `Invalid expectedStatus in table row ${rowIndex + 1}: ${String(cell)}`
  );
}

function parseRowTags(cell: CellValue | undefined, rowIndex: number): string[] {
  if (cell === undefined || cell === null) {
    return [];
  }
  if (typeof cell !== 'string') {
    throw new ContractExpansionError(
      `Invalid tags in table row ${rowIndex + 1}: expected comma-separated string`
    );
  }
  return cell
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

interface ContractOverrides {
  body?: Record<string, unknown> | undefined;
  hasBodyOverride?: boolean | undefined;
  fixtures?: Record<string, { soql: string; field: string }> | undefined;
  expectedStatus?: Contract['expectedStatus'] | undefined;
  validation?: Contract['validation'] | undefined;
  thresholds?: Contract['thresholds'] | undefined;
}

function buildCaseContract(baseContract: Contract, overrides: ContractOverrides): Contract {
  const result: Contract = {
    ...stripCasesAndTable(baseContract),
    fixtures: {
      ...structuredClone(baseContract.fixtures ?? {}),
      ...structuredClone(overrides.fixtures ?? {}),
    },
  };

  if (overrides.hasBodyOverride) {
    if (overrides.body !== undefined) {
      result.body = overrides.body;
    } else {
      delete result.body;
    }
  } else if (baseContract.body !== undefined) {
    result.body = structuredClone(baseContract.body);
  }

  if (overrides.expectedStatus !== undefined) {
    result.expectedStatus = structuredClone(overrides.expectedStatus);
  } else if (baseContract.expectedStatus !== undefined) {
    result.expectedStatus = structuredClone(baseContract.expectedStatus);
  }

  if (baseContract.validation !== undefined || overrides.validation !== undefined) {
    result.validation = {
      ...(baseContract.validation ? structuredClone(baseContract.validation) : {}),
      ...(overrides.validation ? structuredClone(overrides.validation) : {}),
    };
  }

  if (baseContract.thresholds !== undefined || overrides.thresholds !== undefined) {
    result.thresholds = {
      ...(baseContract.thresholds ? structuredClone(baseContract.thresholds) : {}),
      ...(overrides.thresholds ? structuredClone(overrides.thresholds) : {}),
    };
  }

  // Keep ContractSchema invariant: expectedStatus cannot be set both at top level and in validation.
  if (
    overrides.expectedStatus !== undefined &&
    overrides.validation?.expectedStatus === undefined &&
    result.validation?.expectedStatus !== undefined
  ) {
    delete result.validation.expectedStatus;
  } else if (
    overrides.validation?.expectedStatus !== undefined &&
    overrides.expectedStatus === undefined &&
    baseContract.expectedStatus !== undefined
  ) {
    delete result.expectedStatus;
  }

  return result;
}

function parsePathSegments(path: string): string[] {
  if (path.length === 0) {
    throw new ContractExpansionError('Patch path must not be empty');
  }
  const segments = path.split('.');
  for (const seg of segments) {
    if (seg.length === 0) {
      throw new ContractExpansionError(`Invalid patch path "${path}": empty segment`);
    }
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      throw new ContractExpansionError(`Forbidden patch path segment "${seg}" in path "${path}"`);
    }
  }
  return segments;
}

function applyPatch(
  target: Record<string, unknown>,
  patch: NonNullable<CaseItem['patch']>
): Record<string, unknown> {
  if (patch.set !== undefined) {
    for (const [path, value] of Object.entries(patch.set)) {
      setAtPath(target, path, value);
    }
  }
  if (patch.remove !== undefined) {
    for (const path of patch.remove) {
      removeAtPath(target, path);
    }
  }
  return target;
}

function setAtPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const segments = parsePathSegments(path);
  let current: Record<string, unknown> | unknown[] = root;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const nextSeg = segments[i + 1]!;
    const nextContainer = (): Record<string, unknown> | unknown[] =>
      ARRAY_INDEX_RE.test(nextSeg) ? [] : {};

    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_RE.test(seg)) {
        throw new ContractExpansionError(
          `Cannot traverse non-numeric segment "${seg}" on array in path "${path}"`
        );
      }
      const idx = Number(seg);
      const existing = current[idx];
      if (existing === null || typeof existing !== 'object') {
        const created = nextContainer();
        current[idx] = created;
        current = created;
      } else {
        current = existing as Record<string, unknown> | unknown[];
      }
    } else {
      const existing = Object.hasOwn(current, seg) ? current[seg] : undefined;
      if (existing === null || typeof existing !== 'object') {
        const created = nextContainer();
        current[seg] = created;
        current = created;
      } else {
        current = existing as Record<string, unknown> | unknown[];
      }
    }
  }

  const leaf = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    if (!ARRAY_INDEX_RE.test(leaf)) {
      throw new ContractExpansionError(
        `Cannot set non-numeric segment "${leaf}" on array in path "${path}"`
      );
    }
    current[Number(leaf)] = structuredClone(value);
  } else {
    current[leaf] = structuredClone(value);
  }
}

function removeAtPath(root: Record<string, unknown>, path: string): void {
  const segments = parsePathSegments(path);
  let current: Record<string, unknown> | unknown[] = root;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_RE.test(seg)) {
        return;
      }
      const idx = Number(seg);
      const existing = current[idx];
      if (existing === null || typeof existing !== 'object') {
        return;
      }
      current = existing as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, seg)) {
        return;
      }
      const existing = current[seg];
      if (existing === null || typeof existing !== 'object') {
        return;
      }
      current = existing as Record<string, unknown> | unknown[];
    }
  }

  const leaf = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    if (ARRAY_INDEX_RE.test(leaf)) {
      const idx = Number(leaf);
      if (idx < current.length) {
        current.splice(idx, 1);
      }
    }
  } else {
    delete current[leaf];
  }
}

export function templateValue(value: unknown, vars: Map<string, CellValue>): unknown {
  if (typeof value === 'string') {
    return templateString(value, vars);
  }
  if (Array.isArray(value)) {
    return value.map((item) => templateValue(item, vars));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = templateValue(val, vars);
    }
    return out;
  }
  return value;
}

function templateString(str: string, vars: Map<string, CellValue>): unknown {
  const exact = EXACT_PLACEHOLDER_RE.exec(str);
  if (exact) {
    const col = exact[1]!;
    if (!vars.has(col)) {
      throw new ContractExpansionError(`Unknown template column: "${col}"`);
    }
    return vars.get(col);
  }

  return str.replace(TEMPLATE_TOKEN_RE, (match, col: string | undefined) => {
    if (match === '$${') {
      return '${';
    }
    const colName = col ?? '';
    if (!vars.has(colName)) {
      throw new ContractExpansionError(`Unknown template column: "${colName}"`);
    }
    return String(vars.get(colName));
  });
}
