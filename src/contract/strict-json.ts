/**
 * contract/strict-json.ts
 *
 * A JSON parser for text that comes from a Salesforce org (test case bodies and
 * fixtures). It is stricter than `JSON.parse`:
 *
 * - the text is capped at `maxBytes` (UTF-8),
 * - duplicate object keys are an error instead of "last one wins",
 * - `__proto__`, `constructor` and `prototype` keys are rejected at any depth,
 * - nesting is limited so hostile input cannot exhaust the stack.
 */

export class StrictJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StrictJsonError';
  }
}

export interface StrictJsonOptions {
  maxBytes: number;
  maxDepth?: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

export function parseStrictJson(text: string, options: StrictJsonOptions): unknown {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > options.maxBytes)
    throw new StrictJsonError(`is ${bytes} bytes, larger than the ${options.maxBytes} byte limit`);
  return new Parser(text, options.maxDepth ?? 64).parse();
}

class Parser {
  private position = 0;

  constructor(
    private readonly text: string,
    private readonly maxDepth: number
  ) {}

  parse(): unknown {
    this.skipWhitespace();
    const value = this.value(0);
    this.skipWhitespace();
    if (this.position < this.text.length) this.fail('unexpected trailing content');
    return value;
  }

  private fail(message: string): never {
    throw new StrictJsonError(`is not valid JSON: ${message} at position ${this.position}`);
  }

  private skipWhitespace(): void {
    while (/[ \t\r\n]/.test(this.text[this.position] ?? '')) this.position += 1;
  }

  private value(depth: number): unknown {
    if (depth > this.maxDepth) this.fail(`nesting deeper than ${this.maxDepth} levels`);
    const char = this.text[this.position];
    if (char === '{') return this.object(depth);
    if (char === '[') return this.array(depth);
    if (char === '"') return this.string();
    for (const [literal, value] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (this.text.startsWith(literal, this.position)) {
        this.position += literal.length;
        return value;
      }
    }
    NUMBER_RE.lastIndex = this.position;
    const match = NUMBER_RE.exec(this.text);
    if (match) {
      this.position += match[0].length;
      return Number(match[0]);
    }
    return this.fail('unexpected character');
  }

  private object(depth: number): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    const seen = new Set<string>();
    this.position += 1;
    this.skipWhitespace();
    if (this.text[this.position] === '}') {
      this.position += 1;
      return result;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.position] !== '"') this.fail('expected a string key');
      const key = this.string();
      if (FORBIDDEN_KEYS.has(key)) throw new StrictJsonError(`contains the forbidden key "${key}"`);
      if (seen.has(key)) throw new StrictJsonError(`contains the duplicate key "${key}"`);
      seen.add(key);
      this.skipWhitespace();
      if (this.text[this.position] !== ':') this.fail('expected ":"');
      this.position += 1;
      this.skipWhitespace();
      result[key] = this.value(depth + 1);
      this.skipWhitespace();
      const next = this.text[this.position];
      this.position += 1;
      if (next === '}') return result;
      if (next !== ',') {
        this.position -= 1;
        this.fail('expected "," or "}"');
      }
    }
  }

  private array(depth: number): unknown[] {
    const result: unknown[] = [];
    this.position += 1;
    this.skipWhitespace();
    if (this.text[this.position] === ']') {
      this.position += 1;
      return result;
    }
    for (;;) {
      this.skipWhitespace();
      result.push(this.value(depth + 1));
      this.skipWhitespace();
      const next = this.text[this.position];
      this.position += 1;
      if (next === ']') return result;
      if (next !== ',') {
        this.position -= 1;
        this.fail('expected "," or "]"');
      }
    }
  }

  private string(): string {
    let output = '';
    this.position += 1;
    for (;;) {
      const char = this.text[this.position];
      if (char === undefined) this.fail('unterminated string');
      this.position += 1;
      if (char === '"') return output;
      if (char < ' ') this.fail('control character in string');
      if (char !== '\\') {
        output += char;
        continue;
      }
      const escape = this.text[this.position];
      this.position += 1;
      const simple: Record<string, string> = {
        '"': '"',
        '\\': '\\',
        '/': '/',
        b: '\b',
        f: '\f',
        n: '\n',
        r: '\r',
        t: '\t',
      };
      if (escape !== undefined && simple[escape] !== undefined) output += simple[escape];
      else if (escape === 'u') {
        const hex = this.text.slice(this.position, this.position + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('invalid unicode escape');
        output += String.fromCharCode(parseInt(hex, 16));
        this.position += 4;
      } else this.fail('invalid escape sequence');
    }
  }
}
