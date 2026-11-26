/**
 * tui/theme.ts
 *
 * Centralised semantic palette. No ANSI escape sequences live outside this
 * module (except cursor control in terminal.ts/renderer.ts).
 *
 * Colour is adaptive:
 *   0 — disabled (NO_COLOR, --no-color, TERM=dumb, non-TTY)
 *   1 — classic 16-colour ANSI
 *   2 — 256-colour palette
 *   3 — 256-colour palette in a true-colour-capable terminal
 *
 * We deliberately never emit 24-bit colour sequences; 256-colour values are
 * understood by every terminal that advertises true colour, and by older
 * terminals that only advertise 256 colours.
 */

export type ColorLevel = 0 | 1 | 2 | 3;

export interface ColorEnvironment {
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
  /** `--no-color` explicitly disables colour, even when FORCE_COLOR is set. */
  disabled?: boolean;
}

function hasEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(env, key);
}

function parseForceColor(value: string | undefined): ColorLevel | undefined {
  if (value === undefined) return undefined;
  if (value === '0' || value === 'false') return 0;
  if (value === '1' || value === 'true' || value === '') return 1;
  if (value === '2') return 2;
  if (value === '3') return 3;
  return 1;
}

/** Decide how much colour support is available. Pure and testable. */
export function detectColorLevel(options: ColorEnvironment = {}): ColorLevel {
  const env = options.env ?? process.env;
  if (options.disabled) return 0;

  const forced = parseForceColor(env['FORCE_COLOR']);
  if (forced === 0) return 0;

  // NO_COLOR is honoured unless FORCE_COLOR explicitly overrides it.
  if (hasEnv(env, 'NO_COLOR') && forced === undefined) return 0;
  if (env['TERM'] === 'dumb' && forced === undefined) return 0;
  if (options.isTTY === false && forced === undefined) return 0;

  if (forced !== undefined) return forced;

  const colorTerm = (env['COLORTERM'] ?? '').toLowerCase();
  if (colorTerm.includes('truecolor') || colorTerm.includes('24bit')) return 3;

  const term = (env['TERM'] ?? '').toLowerCase();
  if (term.includes('256color') || term.includes('truecolor')) return 2;

  return 1;
}

export type PhaseVisualState =
  'pending' | 'running' | 'success' | 'failure' | 'skipped' | 'warning';

export interface Symbols {
  success: string;
  failure: string;
  running: string;
  pending: string;
  skipped: string;
  bullet: string;
  selected: string;
  ellipsis: string;
  spinner: readonly string[];
}

const UNICODE_SYMBOLS: Symbols = {
  success: '✓',
  failure: '✗',
  running: '▸',
  pending: '·',
  skipped: '–',
  bullet: '•',
  selected: '›',
  ellipsis: '…',
  spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
};

const ASCII_SYMBOLS: Symbols = {
  success: '+',
  failure: 'x',
  running: '>',
  pending: '-',
  skipped: '~',
  bullet: '*',
  selected: '>',
  ellipsis: '...',
  spinner: ['|', '/', '-', '\\'],
};

export interface UnicodeEnvironment {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** `--ascii` forces the fallback. */
  forceAscii?: boolean;
}

/**
 * Heuristic UTF-8 capability detection. It errs on the side of ASCII: a
 * terminal that does not advertise a UTF-8 locale gets the portable markers.
 */
export function detectUnicode(options: UnicodeEnvironment = {}): boolean {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (options.forceAscii) return false;
  if (hasEnv(env, 'API_LENS_ASCII') || hasEnv(env, 'NO_UNICODE')) return false;

  if (platform === 'win32') {
    return Boolean(env['WT_SESSION'] || env['TERM_PROGRAM'] || env['TERM']);
  }

  const locale = env['LC_ALL'] ?? env['LC_CTYPE'] ?? env['LANG'] ?? '';
  if (!locale) return false;
  return /utf-?8/i.test(locale);
}

interface ColorCodes {
  identity: string;
  primary: string;
  secondary: string;
  muted: string;
  dim: string;
  success: string;
  failure: string;
  warning: string;
  info: string;
  schema: string;
  meta: string;
  get: string;
  post: string;
  put: string;
  delete: string;
  status2xx: string;
  status3xx: string;
  status4xx: string;
  status5xx: string;
  selectedBg: string;
  summaryBg: string;
}

const PALETTE_256: ColorCodes = {
  identity: '38;5;81',
  primary: '38;5;231',
  secondary: '38;5;250',
  muted: '38;5;244',
  dim: '38;5;240',
  success: '38;5;114',
  failure: '38;5;203',
  warning: '38;5;221',
  info: '38;5;75',
  schema: '38;5;177',
  meta: '38;5;246',
  get: '38;5;81',
  post: '38;5;114',
  put: '38;5;221',
  delete: '38;5;203',
  status2xx: '38;5;114',
  status3xx: '38;5;75',
  status4xx: '38;5;221',
  status5xx: '38;5;203',
  selectedBg: '48;5;236',
  summaryBg: '48;5;235',
};

const PALETTE_ANSI: ColorCodes = {
  identity: '36',
  primary: '97',
  secondary: '37',
  muted: '90',
  dim: '90',
  success: '32',
  failure: '31',
  warning: '33',
  info: '34',
  schema: '35',
  meta: '90',
  get: '36',
  post: '32',
  put: '33',
  delete: '31',
  status2xx: '32',
  status3xx: '34',
  status4xx: '33',
  status5xx: '31',
  selectedBg: '100',
  summaryBg: '100',
};

export interface Theme {
  readonly level: ColorLevel;
  readonly enabled: boolean;
  readonly symbols: Symbols;

  primary(text: string): string;
  identity(text: string): string;
  secondary(text: string): string;
  muted(text: string): string;
  dim(text: string): string;
  success(text: string): string;
  failure(text: string): string;
  warning(text: string): string;
  info(text: string): string;
  schema(text: string): string;
  meta(text: string): string;

  bold(text: string): string;
  /** Background used behind the active pipeline row. */
  activeRow(text: string): string;
  /** Background used behind summary blocks. */
  summaryBlock(text: string): string;

  method(method: string, text?: string): string;
  status(statusCode: number, text?: string): string;
  phaseState(state: PhaseVisualState, text: string): string;
  accent(text: string): string;
}

function paint(text: string, codes: string, resetCodes: string): string {
  if (!codes) return text;
  return `\u001b[${codes}m${text}\u001b[${resetCodes}m`;
}

function withForeground(code: string, text: string): string {
  return paint(text, code, '39');
}

const RESET_FOREGROUND = '39';
const RESET_FOREGROUND_BOLD = '39;22';

export function createTheme(level: ColorLevel, symbols: Symbols = UNICODE_SYMBOLS): Theme {
  const enabled = level > 0;
  const palette = level >= 2 ? PALETTE_256 : PALETTE_ANSI;

  const fg = (code: string) => (text: string) => (enabled ? withForeground(code, text) : text);
  const bold = (text: string) => (enabled ? paint(text, '1', RESET_FOREGROUND_BOLD) : text);
  const block = (code: string, text: string) => (enabled ? paint(text, code, '49') : text);

  return {
    level,
    enabled,
    symbols,
    primary: fg(palette.primary),
    identity: fg(palette.identity),
    secondary: fg(palette.secondary),
    muted: fg(palette.muted),
    dim: fg(palette.dim),
    success: fg(palette.success),
    failure: fg(palette.failure),
    warning: fg(palette.warning),
    info: fg(palette.info),
    schema: fg(palette.schema),
    meta: fg(palette.meta),
    bold,
    activeRow: (text: string) => block(palette.selectedBg, text),
    summaryBlock: (text: string) => block(palette.summaryBg, text),
    method(method: string, text = method): string {
      const upper = method.toUpperCase();
      if (upper === 'GET') return fg(palette.get)(text);
      if (upper === 'POST') return fg(palette.post)(text);
      if (upper === 'PUT' || upper === 'PATCH') return fg(palette.put)(text);
      if (upper === 'DELETE') return fg(palette.delete)(text);
      return fg(palette.info)(text);
    },
    status(statusCode: number, text = String(statusCode)): string {
      if (statusCode >= 500) return fg(palette.status5xx)(text);
      if (statusCode >= 400) return fg(palette.status4xx)(text);
      if (statusCode >= 300) return fg(palette.status3xx)(text);
      if (statusCode >= 200) return fg(palette.status2xx)(text);
      return fg(palette.meta)(text);
    },
    phaseState(state: PhaseVisualState, text: string): string {
      switch (state) {
        case 'success':
          return fg(palette.success)(text);
        case 'failure':
          return fg(palette.failure)(text);
        case 'running':
          return fg(palette.identity)(text);
        case 'warning':
          return fg(palette.warning)(text);
        case 'skipped':
          return fg(palette.dim)(text);
        case 'pending':
        default:
          return fg(palette.muted)(text);
      }
    },
    accent: fg(palette.identity),
  };
}

export { UNICODE_SYMBOLS, ASCII_SYMBOLS };
export const RESET = '\u001b[0m';
export { RESET_FOREGROUND };
