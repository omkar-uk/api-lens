/**
 * test/csv-table.test.ts
 *
 * Covers Task 06: RFC 4180 CSV parser, typed headers, path security,
 * size/row caps, column matching, schema rules, and end-to-end expansion.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CsvTableError,
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  loadContractTableFile,
  loadCsvTable,
  parseCsv,
  parseCsvTable,
} from '../src/contract/csv.js';
import { expandContract } from '../src/contract/expand.js';
import { ContractSchema } from '../src/contract/schema.js';
import { buildContractWorkItems } from '../src/contract/work-items.js';

describe('parseCsv (RFC 4180)', () => {
  it('parses quotes, escaped quotes, CRLF/LF, embedded newlines, and UTF-8 BOM', () => {
    const csv =
      '\uFEFFname,note,extra\r\n' +
      '"Alice, Jr.","He said ""hi""",ok\r\n' +
      '"Bob","Line 1\nLine 2\r\nLine 3",\n' +
      '"",,\n';

    const records = parseCsv(csv, 'contacts.csv');
    expect(records).toEqual([
      { line: 1, fields: ['name', 'note', 'extra'] },
      { line: 2, fields: ['Alice, Jr.', 'He said "hi"', 'ok'] },
      { line: 3, fields: ['Bob', 'Line 1\nLine 2\r\nLine 3', ''] },
      { line: 6, fields: ['', '', ''] },
    ]);
  });

  it('handles files without a trailing newline and trailing empty cells', () => {
    const records = parseCsv('a,b\n1,', 'data.csv');
    expect(records).toEqual([
      { line: 1, fields: ['a', 'b'] },
      { line: 2, fields: ['1', ''] },
    ]);
  });

  it('handles single-column empty quoted fields at EOF', () => {
    const records = parseCsv('a\n""', 'single.csv');
    expect(records).toEqual([
      { line: 1, fields: ['a'] },
      { line: 2, fields: [''] },
    ]);
  });

  it('reports unterminated quotes with file name and starting line number', () => {
    expect(() => parseCsv('a,b\n"unclosed\nnext line', 'bad.csv')).toThrowError(
      /bad\.csv:2: Unterminated quoted field/
    );
  });

  it('reports unexpected characters after closing quotes with file name and line', () => {
    expect(() => parseCsv('a,b\n"ok"oops,1', 'bad.csv')).toThrowError(
      /bad\.csv:2: Unexpected character "o" after closing quote/
    );
  });

  it('reports bare quotes in unquoted fields with file name and line', () => {
    expect(() => parseCsv('a,b\nfoo"bar,1', 'bad.csv')).toThrowError(
      /bad\.csv:2: Unexpected quote in unquoted field/
    );
  });
});

describe('parseCsvTable (typed headers, caps, column checks)', () => {
  it('converts expectedStatus and typed headers while keeping untyped and :string columns as strings', () => {
    const csv = [
      'name,firstName,age:number,active:boolean,note:string,expectedStatus,tags',
      'valid,Arvind,30,true,12345,200,"smoke,positive"',
      'nulls,007,,FALSE,null,null,',
      'bool-string,true,0,True,false,,neg',
    ].join('\n');

    const table = parseCsvTable(csv, { fileName: 'cases.csv' });
    expect(table.columns).toEqual([
      'name',
      'firstName',
      'age',
      'active',
      'note',
      'expectedStatus',
      'tags',
    ]);
    expect(table.rows).toEqual([
      ['valid', 'Arvind', 30, true, '12345', 200, 'smoke,positive'],
      ['nulls', '007', null, false, 'null', null, ''],
      ['bool-string', 'true', 0, true, 'false', null, 'neg'],
    ]);
  });

  it('reports invalid typed cell values with file name and line number', () => {
    expect(() =>
      parseCsvTable('name,age:number\nok,not-a-num', { fileName: 'ages.csv' })
    ).toThrowError(/ages\.csv:2: Invalid number "not-a-num" for column "age"/);

    expect(() =>
      parseCsvTable('name,active:boolean\nok,yes', { fileName: 'flags.csv' })
    ).toThrowError(/flags\.csv:2: Invalid boolean "yes" for column "active"/);
  });

  it('reports unknown header types, empty names, and duplicate column names', () => {
    expect(() => parseCsvTable('name,age:date\nok,2026-01-01', { fileName: 'h.csv' })).toThrowError(
      /h\.csv:1: Invalid column type "date"/
    );
    expect(() => parseCsvTable('name,:number\nok,1', { fileName: 'h.csv' })).toThrowError(
      /h\.csv:1: Empty column name/
    );
    expect(() => parseCsvTable('age,age:number\n1,2', { fileName: 'h.csv' })).toThrowError(
      /h\.csv:1: Duplicate column name "age"/
    );
  });

  it('validates expectedColumns when the contract specifies table.columns', () => {
    const csv = 'name,firstName,expectedStatus\nok,Arvind,200\n';
    expect(
      parseCsvTable(csv, {
        fileName: 'c.csv',
        expectedColumns: ['name', 'firstName', 'expectedStatus'],
      }).columns
    ).toEqual(['name', 'firstName', 'expectedStatus']);

    expect(() =>
      parseCsvTable(csv, {
        fileName: 'c.csv',
        expectedColumns: ['name', 'lastName', 'expectedStatus'],
      })
    ).toThrowError(/c\.csv:1: CSV columns .* do not match contract columns/);
  });

  it('reports column-count mismatches with the physical line number', () => {
    const csv = 'a,b\n"multi\nline",1\nonlyone\n';
    expect(() => parseCsvTable(csv, { fileName: 'width.csv' })).toThrowError(
      /width\.csv:4: Expected 2 columns, got 1/
    );
  });

  it('rejects empty files and header-only files', () => {
    expect(() => parseCsvTable('', { fileName: 'empty.csv' })).toThrowError(
      /empty\.csv:1: CSV file is empty/
    );
    expect(() => parseCsvTable('name,email\n', { fileName: 'header.csv' })).toThrowError(
      /header\.csv:1: CSV file must contain at least one data row/
    );
  });

  it('enforces the 1 MB size cap and 1000-row cap', () => {
    const oversized = 'a\n' + 'x'.repeat(MAX_CSV_BYTES);
    expect(() => parseCsvTable(oversized, { fileName: 'big.csv' })).toThrowError(
      /big\.csv:1: CSV file exceeds maximum size of 1 MB/
    );

    const exactLines = ['name', ...Array.from({ length: MAX_CSV_ROWS }, (_, i) => `r${i}`)];
    expect(parseCsvTable(exactLines.join('\n'), { fileName: 'ok.csv' }).rows).toHaveLength(
      MAX_CSV_ROWS
    );

    const overLines = ['name', ...Array.from({ length: MAX_CSV_ROWS + 1 }, (_, i) => `r${i}`)];
    expect(() => parseCsvTable(overLines.join('\n'), { fileName: 'too-many.csv' })).toThrowError(
      /too-many\.csv:1002: CSV file exceeds maximum of 1000 rows/
    );
  });
});

describe('ContractSchema table.file rules', () => {
  const base = {
    spec: 'contacts.v1.api.yaml',
    endpoint: '/services/apexrest/contacts',
    method: 'POST',
  };

  it('accepts table.file without columns', () => {
    expect(
      ContractSchema.safeParse({ ...base, table: { file: 'data/contacts.csv' } }).success
    ).toBe(true);
  });

  it('rejects inline rows without columns and rejects specifying both rows and file', () => {
    expect(ContractSchema.safeParse({ ...base, table: { rows: [['a']] } }).success).toBe(false);
    expect(
      ContractSchema.safeParse({
        ...base,
        table: { columns: ['name'], rows: [['a']], file: 'data/contacts.csv' },
      }).success
    ).toBe(false);
  });
});

describe('loadCsvTable path security and end-to-end expansion', () => {
  let rootDir: string;
  let contractDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'api-lens-csv-'));
    contractDir = join(rootDir, 'contracts');
    outsideDir = join(rootDir, 'outside');
    await mkdir(join(contractDir, 'data'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('rejects absolute paths, .. traversal, and symlinks escaping the contract directory', async () => {
    const contractFile = join(contractDir, 'contacts.contract.yaml');
    const outsideCsv = join(outsideDir, 'secret.csv');
    await writeFile(outsideCsv, 'name\noutside\n', 'utf8');
    await symlink(outsideCsv, join(contractDir, 'data', 'escape.csv'));

    await expect(loadCsvTable('/etc/passwd', contractFile)).rejects.toThrow(
      /absolute paths are not allowed/
    );
    await expect(loadCsvTable('../outside/secret.csv', contractFile)).rejects.toThrow(
      /must stay within the contract directory/
    );
    await expect(loadCsvTable('data/../../outside/secret.csv', contractFile)).rejects.toThrow(
      /must stay within the contract directory/
    );
    await expect(loadCsvTable('data/escape.csv', contractFile)).rejects.toThrow(
      /resolved path escapes the contract directory/
    );
  });

  it('allows symlinks that stay within the contract directory', async () => {
    const contractFile = join(contractDir, 'contacts.contract.yaml');
    const targetCsv = join(contractDir, 'data', 'real.csv');
    await writeFile(targetCsv, 'name,count:number\nok,5\n', 'utf8');
    await symlink(targetCsv, join(contractDir, 'link.csv'));

    const table = await loadCsvTable('link.csv', contractFile);
    expect(table).toEqual({ columns: ['name', 'count'], rows: [['ok', 5]] });
  });

  it('enforces the 1 MB file size cap on disk before parsing', async () => {
    const contractFile = join(contractDir, 'contacts.contract.yaml');
    const hugeCsv = join(contractDir, 'data', 'huge.csv');
    await writeFile(hugeCsv, 'a\n' + 'x'.repeat(MAX_CSV_BYTES + 10), 'utf8');

    await expect(loadCsvTable('data/huge.csv', contractFile)).rejects.toThrow(
      /data\/huge\.csv:1: CSV file exceeds maximum size of 1 MB/
    );
  });

  it('expands a CSV-backed contract end-to-end via loadContractTableFile and expandContract', async () => {
    const contractFile = join(contractDir, 'contacts.contract.yaml');
    await writeFile(
      join(contractDir, 'data', 'contacts.csv'),
      [
        'name,firstName,age:number,active:boolean,note:string,expectedStatus,tags',
        'ok,Arvind,30,true,0042,200,"smoke,positive"',
        'bad,"Priya, Jr.",,false,keep me,400,negative',
      ].join('\n'),
      'utf8'
    );

    const parsed = ContractSchema.parse({
      spec: 'contacts.v1.api.yaml',
      endpoint: '/services/apexrest/contacts',
      method: 'POST',
      fixtures: { contactId: { soql: 'SELECT Id FROM Contact LIMIT 1', field: 'Id' } },
      body: {
        id: '{contactId}',
        firstName: '${firstName}',
        age: '${age}',
        active: '${active}',
        note: '${note}',
      },
      table: { file: 'data/contacts.csv' },
    });

    const withRows = await loadContractTableFile(parsed, contractFile);
    const expanded = expandContract(withRows);

    expect(expanded).toHaveLength(2);
    expect(expanded[0]).toMatchObject({
      id: 'ok',
      name: 'ok',
      tags: ['smoke', 'positive'],
      contract: {
        expectedStatus: 200,
        body: {
          id: '{contactId}',
          firstName: 'Arvind',
          age: 30,
          active: true,
          note: '0042',
        },
      },
    });
    expect(expanded[1]).toMatchObject({
      id: 'bad',
      name: 'bad',
      tags: ['negative'],
      contract: {
        expectedStatus: 400,
        body: {
          id: '{contactId}',
          firstName: 'Priya, Jr.',
          age: null,
          active: false,
          note: 'keep me',
        },
      },
    });
  });

  it('loads CSV tables in buildContractWorkItems and turns CSV errors into tool errors', async () => {
    const csvPath = join(contractDir, 'data', 'contacts.csv');
    await writeFile(csvPath, 'name,email,expectedStatus\nok,a@b.com,200\n', 'utf8');

    const goodYaml = join(contractDir, 'good.contract.yaml');
    await writeFile(
      goodYaml,
      [
        'spec: contacts.v1.api.yaml',
        'endpoint: /services/apexrest/contacts',
        'method: POST',
        'body:',
        "  email: '${email}'",
        'table:',
        '  file: data/contacts.csv',
      ].join('\n'),
      'utf8'
    );

    const badYaml = join(contractDir, 'bad.contract.yaml');
    await writeFile(
      badYaml,
      [
        'spec: contacts.v1.api.yaml',
        'endpoint: /services/apexrest/contacts',
        'method: POST',
        'body:',
        "  email: '${email}'",
        'table:',
        '  columns: [name, wrongCol, expectedStatus]',
        '  file: data/contacts.csv',
      ].join('\n'),
      'utf8'
    );

    const items = await buildContractWorkItems([goodYaml, badYaml]);
    expect(items).toHaveLength(2);
    expect(items[0]?.resolved?.caseName).toBe('ok');
    expect(items[0]?.resolved?.contract.body).toEqual({ email: 'a@b.com' });
    expect(items[0]?.resolved?.contract.expectedStatus).toBe(200);
    expect(items[1]?.resolved).toBeUndefined();
    expect(items[1]?.error).toMatch(/data\/contacts\.csv:1: CSV columns .* do not match/);
    expect(CsvTableError).toBeDefined();
  });
});
