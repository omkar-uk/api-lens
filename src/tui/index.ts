/**
 * tui/index.ts
 *
 * The interactive presenter. It owns terminal lifecycle and rendering, but it
 * never performs authentication, HTTP requests or schema validation. Every
 * piece of business state arrives through `ValidationEvent`s.
 */

import type { ValidationError } from '../report/index.js';
import type { RunOutcome, ValidationEvent } from '../validation/events.js';
import {
  ConsolePresenter,
  type RunContext,
  type ValidationPresenter,
} from '../validation/presenter.js';
import { FrameClock } from './animations.js';
import { renderContractInfo } from './components/contract-info.js';
import { renderExecutionList } from './components/execution-list.js';
import { renderHeader } from './components/header.js';
import { renderProgress } from './components/progress.js';
import { renderInspectHint, renderResultPanel } from './components/result-panel.js';
import { renderStatus } from './components/status.js';
import { LiveRegion } from './renderer.js';
import { applyInspectorKey, createInspectorState, renderInspector } from './inspector.js';
import type { ParsedKey } from './keyboard.js';
import type { ViewContext } from './layout.js';
import {
  advanceUiFrame,
  applyValidationEvent,
  completeUiState,
  initialUiState,
  toggleHelp,
  type UiState,
} from './state.js';
import { TerminalSession, detectCapabilities, type TerminalCapabilities } from './terminal.js';
import type { SignalTarget } from './signals.js';
import { ASCII_SYMBOLS, UNICODE_SYMBOLS, createTheme, type Theme } from './theme.js';
import { truncate } from './text.js';

export interface TuiPresenterOptions {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  env?: NodeJS.ProcessEnv;
  colorDisabled?: boolean;
  forceAscii?: boolean;
  animation?: boolean;
  inspect?: boolean;
  verbose?: boolean;
  /** Show the application header. Defaults to true; later work items omit it. */
  header?: boolean;
  signalTarget?: SignalTarget;
  onTerminate?: (signal: 'SIGINT' | 'SIGTERM') => void;
}

const MAX_CONTENT_WIDTH = 110;

interface Layout {
  width: number;
  height: number;
  compact: boolean;
}

export class TuiPresenter implements ValidationPresenter {
  private readonly options: TuiPresenterOptions;
  private readonly fallback: ConsolePresenter;
  private readonly session: TerminalSession;
  private readonly renderer: LiveRegion;
  private readonly theme: Theme;
  private readonly frameClock: FrameClock;

  private state: UiState = initialUiState();
  private capabilities: TerminalCapabilities;
  private layout: Layout;
  private fallbackMode = false;
  private finished = false;
  private disposed = false;
  private renderedOnce = false;

  constructor(options: TuiPresenterOptions = {}) {
    this.options = options;
    this.fallback = new ConsolePresenter({
      ...(options.verbose ? { verbose: true } : {}),
      ...(options.forceAscii ? { ascii: true } : {}),
    });

    const stdin = options.stdin ?? process.stdin;
    const stdout = options.stdout ?? process.stdout;
    const env = options.env ?? process.env;

    this.capabilities = detectCapabilities({
      stdin,
      stdout,
      env,
      ...(options.colorDisabled !== undefined ? { colorDisabled: options.colorDisabled } : {}),
      ...(options.forceAscii !== undefined ? { forceAscii: options.forceAscii } : {}),
    });

    this.theme = createTheme(
      this.capabilities.colorLevel,
      this.capabilities.unicode ? UNICODE_SYMBOLS : ASCII_SYMBOLS
    );
    this.session = new TerminalSession({
      stdin,
      stdout,
      env,
      ...(options.colorDisabled !== undefined ? { colorDisabled: options.colorDisabled } : {}),
      ...(options.forceAscii !== undefined ? { forceAscii: options.forceAscii } : {}),
      ...(options.signalTarget !== undefined ? { signalTarget: options.signalTarget } : {}),
      ...(options.onTerminate !== undefined ? { onTerminate: options.onTerminate } : {}),
      onKey: (key) => this.handleKey(key),
      onResize: (capabilities) => this.handleResize(capabilities),
    });

    this.renderer = new LiveRegion(this.session);
    this.layout = this.computeLayout(this.capabilities);

    this.frameClock = new FrameClock(() => this.tick());
  }

  start(context: RunContext): void {
    if (this.disposed) return;
    if (!this.capabilities.interactive) {
      // Defence in depth: the CLI selects the plain presenter, but a caller may
      // construct this class directly with pipes or redirected streams.
      this.fallbackMode = true;
      return;
    }
    try {
      this.session.start();
      this.state = { ...initialUiState(), contractFile: context.contractFile };
      if (!this.animationEnabled()) {
        this.state = { ...this.state, startupFrame: 2 };
      }
      this.capabilities = this.session.getCapabilities();
      this.layout = this.computeLayout(this.capabilities);
      this.render(false);
      if (this.animationEnabled()) this.frameClock.start();
    } catch {
      this.enableFallback();
    }
  }

  emit(event: ValidationEvent): void {
    if (this.fallbackMode || this.finished || this.disposed) return;
    try {
      this.state = applyValidationEvent(this.state, event);
      if (event.type === 'run:start') {
        this.state = { ...this.state, contractFile: event.contractFile };
      }
      this.render(false);
    } catch {
      this.enableFallback();
    }
  }

  note(message: string): void {
    // Live detail arrives as structured events. If the terminal disappeared we
    // delegate to the plain presenter so verbose diagnostics are not lost.
    if (this.fallbackMode) this.fallback.note(message);
  }

  diagnostic(message: string): void {
    // The engine follows every diagnostic with a phase:failure event and a
    // final RunOutcome, which is what the TUI renders. Once the TUI is gone,
    // fall back to plain stderr output.
    if (this.fallbackMode) this.fallback.diagnostic(message);
  }

  async finish(outcome: RunOutcome): Promise<void> {
    this.finished = true;
    this.frameClock.stop();

    if (this.fallbackMode || !this.session.isRenderable()) {
      this.fallback.finish(outcome);
      return;
    }

    try {
      this.state = completeUiState(this.state, outcome);
      this.renderFinalFrame();
      const reportLines = renderResultPanel(outcome, this.viewContext());
      this.writeStatic(reportLines);

      if (
        this.options.inspect === true &&
        outcome.kind === 'report' &&
        !outcome.report.isValid &&
        outcome.report.errors.length > 0 &&
        this.capabilities.interactive
      ) {
        await this.runInspector(outcome.report.errors);
      } else if (outcome.kind === 'report' && !outcome.report.isValid) {
        this.writeStatic(renderInspectHint(this.viewContext(), outcome.report.errors.length));
      }
    } catch {
      this.enableFallback();
      this.fallback.finish(outcome);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frameClock.stop();
    try {
      if (!this.finished) this.renderer.clear();
    } catch {
      // Ignore rendering teardown failures.
    }
    this.session.setKeyHandler(undefined);
    this.session.setResizeHandler(undefined);
    this.session.dispose();
  }

  private animationEnabled(): boolean {
    return this.options.animation !== false && this.capabilities.interactive;
  }

  private computeLayout(capabilities: TerminalCapabilities): Layout {
    const width = Math.max(20, Math.min(capabilities.columns, MAX_CONTENT_WIDTH) - 1);
    const height = Math.max(10, capabilities.rows);
    return { width, height, compact: width < 72 || height < 30 };
  }

  private viewContext(): ViewContext {
    return {
      width: this.layout.width,
      height: this.layout.height,
      theme: this.theme,
      compact: this.layout.compact,
      verbose: this.options.verbose === true,
      animated: this.animationEnabled(),
    };
  }

  private tick(): void {
    if (this.finished || this.disposed) return;
    const needsFrame =
      this.state.status === 'running' &&
      (this.state.activePhase !== undefined || this.state.startupFrame < 2);
    if (!needsFrame) return;
    this.state = advanceUiFrame(this.state);
    this.render(false);
  }

  private handleKey(key: ParsedKey): void {
    if (this.finished || this.disposed) return;
    if (key.type === 'ctrlc') {
      this.session.terminate('SIGINT');
      return;
    }
    if (key.type === 'char' && key.char === '?') {
      this.state = toggleHelp(this.state);
      this.render(true);
    }
  }

  private handleResize(capabilities: TerminalCapabilities): void {
    if (this.finished || this.disposed) return;
    this.capabilities = capabilities;
    this.layout = this.computeLayout(capabilities);
    try {
      this.render(true);
    } catch {
      this.enableFallback();
    }
  }

  private render(force: boolean): void {
    if (this.fallbackMode || this.disposed || !this.session.isRenderable()) return;
    const lines = this.composeFrame(true, true);
    this.renderer.render(
      lines,
      this.layout.width,
      force || !this.renderedOnce,
      this.theme.symbols.ellipsis
    );
    this.renderedOnce = true;
  }

  private composeFrame(includeFooter: boolean, includeProgress: boolean): string[] {
    const context = this.viewContext();
    const { width, height } = this.layout;
    const budget = Math.max(6, height - 1);
    const lines: string[] = [];
    const showContract = height >= 16;
    const showProgress = includeProgress && height >= 18;

    if (this.options.header !== false) {
      lines.push(...renderHeader(this.state, context));
      lines.push('');
    }

    if (showContract) {
      lines.push(...renderContractInfo(this.state, context));
      lines.push('');
    }

    lines.push(...renderExecutionList(this.state, context));

    if (showProgress) {
      const progress = renderProgress(this.state, context);
      if (progress.length > 0) {
        lines.push('');
        lines.push(...progress.slice(0, context.compact ? 3 : 4));
      }
    }

    if (includeFooter && height >= 12) {
      lines.push('');
      lines.push(...renderStatus(this.state, context));
    }

    const clipped = lines.map((line) => truncate(line, width, this.theme.symbols.ellipsis));
    return clipped.slice(0, budget);
  }

  /** Final live frame: drop the footer and live detail, keep the completed pipeline. */
  private renderFinalFrame(): void {
    if (!this.session.isRenderable()) return;
    const lines = this.composeFrame(false, false);
    this.renderer.render(lines, this.layout.width, true, this.theme.symbols.ellipsis);
    this.renderer.detach();
  }

  private writeStatic(lines: readonly string[]): void {
    if (lines.length === 0) return;
    const width = this.layout.width;
    const output = lines
      .map((line) => truncate(line, width, this.theme.symbols.ellipsis))
      .join('\n');
    this.session.write(`\n${output}\n`);
  }

  private runInspector(errors: readonly ValidationError[]): Promise<void> {
    return new Promise((resolve) => {
      let inspector = createInspectorState(errors);
      const pageSize = 5;

      const render = (): void => {
        if (!this.session.isRenderable()) {
          resolve();
          return;
        }
        const context: ViewContext = {
          ...this.viewContext(),
          height: Math.max(14, this.layout.height - 1),
        };
        const lines = renderInspector(inspector, context).map((line) =>
          truncate(line, this.layout.width, this.theme.symbols.ellipsis)
        );
        try {
          this.renderer.render(
            lines.slice(0, Math.max(6, this.layout.height - 1)),
            this.layout.width,
            true,
            this.theme.symbols.ellipsis
          );
        } catch {
          resolve();
        }
      };

      const close = (): void => {
        try {
          this.renderer.clear();
        } catch {
          // Ignore; disposal will restore the cursor anyway.
        }
        this.session.setKeyHandler(undefined);
        resolve();
      };

      this.session.setKeyHandler((key) => {
        if (!inspector.open) {
          close();
          return;
        }
        const result = applyInspectorKey(inspector, key, pageSize);
        inspector = result.state;
        if (result.close) {
          inspector = { ...inspector, open: false };
          close();
          return;
        }
        render();
      });

      render();
    });
  }

  private enableFallback(): void {
    if (this.fallbackMode) return;
    this.fallbackMode = true;
    this.frameClock.stop();
    try {
      this.renderer.clear();
    } catch {
      // Ignore.
    }
    this.session.dispose();
  }
}
