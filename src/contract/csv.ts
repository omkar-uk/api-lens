/**
 * contract/csv.ts
 *
 * RFC 4180 CSV parser and safe file loader for table-driven contract cases.
 */

import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Contract } from './schema.js';

export const MAX_CSV_BYTES = 1024 * 1024;
export const MAX_CSV_ROWS = 1000;

export type CsvCellValue = string | number | boolean | null;
type ColumnType = 'string' | 'number' | 'boolean';

export interface ParsedCsvRecord {
  line: number;
  fields: string[];
}

export interface ParsedCsvTable {
  columns: string[];
  rows: CsvCellValue[][];
}

interface ParsedHeaderColumn {
  name: string;
  type: ColumnType;
}

export class CsvTableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CsvTableError';
  }
}

/**
 * Parses RFC 4180 CSV text into records with 1-based starting line numbers.
 * Supports quoted fields, `""` escaped quotes, CRLF/LF, embedded newlines, and UTF-8 BOM.
 */
export function parseCsv(text: string, fileName = 'table.csv'): ParsedCsvRecord[] {
  if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
    throw new CsvTableError(
      `${fileName}:1: CSV file exceeds maximum size of 1 MB (${MAX_CSV_BYTES} bytes)`
    );
  }

  const input = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (input.length === 0) return [];

  const records: ParsedCsvRecord[] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStart = true;
  let justClosedQuote = false;
  let line = 1;
  let recordStartLine = 1;
  let quoteStartLine = 1;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else if (ch === '\r') {
        if (input[i + 1] === '\n') {
          field += '\r\n';
          i++;
        } else {
          field += '\r';
        }
        line++;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ',') {
        row.push(field);
        field = '';
        fieldStart = true;
        justClosedQuote = false;
      } else if (ch === '\r' || ch === '\n') {
        row.push(field);
        records.push({ line: recordStartLine, fields: row });
        row = [];
        field = '';
        fieldStart = true;
        justClosedQuote = false;
        if (ch === '\r' && input[i + 1] === '\n') i++;
        line++;
        recordStartLine = line;
      } else {
        throw new CsvTableError(
          `${fileName}:${line}: Unexpected character "${ch}" after closing quote`
        );
      }
      continue;
    }

    if (fieldStart && ch === '"') {
      inQuotes = true;
      fieldStart = false;
      quoteStartLine = line;
    } else if (ch === '"') {
      throw new CsvTableError(`${fileName}:${line}: Unexpected quote in unquoted field`);
    } else if (ch === ',') {
      row.push(field);
      field = '';
      fieldStart = true;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      records.push({ line: recordStartLine, fields: row });
      row = [];
      field = '';
      fieldStart = true;
      if (ch === '\r' && input[i + 1] === '\n') i++;
      line++;
      recordStartLine = line;
    } else {
      field += ch;
      fieldStart = false;
    }
  }

  if (inQuotes) {
    throw new CsvTableError(`${fileName}:${quoteStartLine}: Unterminated quoted field`);
  }

  if (!fieldStart || row.length > 0 || justClosedQuote) {
    row.push(field);
    records.push({ line: recordStartLine, fields: row });
  }

  return records;
}

/**
 * Parses CSV text into typed table columns and rows, enforcing header syntax,
 * column matching, row width, and row-count caps.
 */
export function parseCsvTable(
  text: string,
  options?: { fileName?: string; expectedColumns?: readonly string[] }
): ParsedCsvTable {
  const fileName = options?.fileName ?? 'table.csv';
  const records = parseCsv(text, fileName);

  if (records.length === 0) {
    throw new CsvTableError(`${fileName}:1: CSV file is empty; expected header row`);
  }

  const headerRecord = records[0]!;
  const headers = parseHeaders(headerRecord.fields, fileName, headerRecord.line);
  const columns = headers.map((h) => h.name);

  if (options?.expectedColumns !== undefined) {
    const expected = options.expectedColumns;
    const matches =
      columns.length === expected.length && columns.every((col, idx) => col === expected[idx]);
    if (!matches) {
      throw new CsvTableError(
        `${fileName}:${headerRecord.line}: CSV columns [${columns.join(', ')}] do not match contract columns [${expected.join(', ')}]`
      );
    }
  }

  const dataRecords = records.slice(1);
  if (dataRecords.length === 0) {
    throw new CsvTableError(`${fileName}:1: CSV file must contain at least one data row`);
  }

  const rows: CsvCellValue[][] = [];
  for (let r = 0; r < dataRecords.length; r++) {
    const record = dataRecords[r]!;
    if (r >= MAX_CSV_ROWS) {
      throw new CsvTableError(
        `${fileName}:${record.line}: CSV file exceeds maximum of ${MAX_CSV_ROWS} rows`
      );
    }
    if (record.fields.length !== headers.length) {
      throw new CsvTableError(
        `${fileName}:${record.line}: Expected ${headers.length} columns, got ${record.fields.length}`
      );
    }
    rows.push(
      record.fields.map((cell, c) => convertCell(cell, headers[c]!, fileName, record.line))
    );
  }

  return { columns, rows };
}

function parseHeaders(fields: string[], fileName: string, line: number): ParsedHeaderColumn[] {
  const seen = new Set<string>();
  return fields.map((raw) => {
    const colon = raw.indexOf(':');
    let name: string;
    let type: ColumnType;

    if (colon === -1) {
      name = raw;
      type = name === 'expectedStatus' ? 'number' : 'string';
    } else {
      name = raw.slice(0, colon);
      const rawType = raw.slice(colon + 1);
      if (rawType !== 'number' && rawType !== 'boolean' && rawType !== 'string') {
        throw new CsvTableError(
          `${fileName}:${line}: Invalid column type "${rawType}" in header "${raw}" (expected number, boolean, or string)`
        );
      }
      type = rawType;
    }

    if (name.trim().length === 0) {
      throw new CsvTableError(`${fileName}:${line}: Empty column name in header "${raw}"`);
    }
    if (seen.has(name)) {
      throw new CsvTableError(`${fileName}:${line}: Duplicate column name "${name}" in CSV header`);
    }
    seen.add(name);
    return { name, type };
  });
}

function convertCell(
  raw: string,
  header: ParsedHeaderColumn,
  fileName: string,
  line: number
): CsvCellValue {
  if (header.type === 'string') return raw;

  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === 'null') return null;

  if (header.type === 'number') {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      throw new CsvTableError(
        `${fileName}:${line}: Invalid number "${raw}" for column "${header.name}"`
      );
    }
    return num;
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  throw new CsvTableError(
    `${fileName}:${line}: Invalid boolean "${raw}" for column "${header.name}"`
  );
}

/**
 * Safely resolves and loads a CSV table file relative to the contract file,
 * rejecting absolute paths, `..` escapes, symlinks escaping the contract
 * directory, and files larger than 1 MB.
 */
export async function loadCsvTable(
  csvPath: string,
  contractFilePath: string,
  expectedColumns?: readonly string[]
): Promise<ParsedCsvTable> {
  if (isAbsolute(csvPath) || /^[A-Za-z]:[/\\]/.test(csvPath)) {
    throw new CsvTableError(`Invalid table.file "${csvPath}": absolute paths are not allowed`);
  }

  const contractAbs = resolve(process.cwd(), contractFilePath);
  const contractDir = dirname(contractAbs);
  const candidatePath = resolve(contractDir, csvPath);
  const relLexical = relative(contractDir, candidatePath);
  if (relLexical === '' || relLexical.startsWith('..') || isAbsolute(relLexical)) {
    throw new CsvTableError(
      `Invalid table.file "${csvPath}": path must stay within the contract directory`
    );
  }

  let realContractDir: string;
  let realCsvPath: string;
  try {
    realContractDir = await realpath(contractDir);
    realCsvPath = await realpath(candidatePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CsvTableError(`Failed to resolve table.file "${csvPath}": ${message}`, {
      cause: error,
    });
  }

  const relReal = relative(realContractDir, realCsvPath);
  if (relReal === '' || relReal.startsWith('..') || isAbsolute(relReal)) {
    throw new CsvTableError(
      `Invalid table.file "${csvPath}": resolved path escapes the contract directory`
    );
  }

  const info = await stat(realCsvPath);
  if (!info.isFile()) {
    throw new CsvTableError(`Invalid table.file "${csvPath}": path is not a regular file`);
  }
  if (info.size > MAX_CSV_BYTES) {
    throw new CsvTableError(
      `${csvPath}:1: CSV file exceeds maximum size of 1 MB (${MAX_CSV_BYTES} bytes)`
    );
  }

  const content = await readFile(realCsvPath, 'utf8');
  return parseCsvTable(content, {
    fileName: csvPath,
    ...(expectedColumns !== undefined ? { expectedColumns } : {}),
  });
}

/**
 * Loads `contract.table.file` into `contract.table.columns` and `contract.table.rows`
 * before passing the contract to the pure `expandContract` function.
 */
export async function loadContractTableFile(
  contract: Contract,
  contractFilePath: string
): Promise<Contract> {
  if (contract.table?.file === undefined) return contract;

  const loaded = await loadCsvTable(contract.table.file, contractFilePath, contract.table.columns);
  return {
    ...contract,
    table: {
      columns: loaded.columns,
      rows: loaded.rows,
    },
  };
}
