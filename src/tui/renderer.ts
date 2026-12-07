/**
 * tui/renderer.ts
 *
 * Minimal live-region renderer using only ANSI cursor movement.
 * No alternate screen buffer, so the final frame remains in normal scrollback.
 */

import { truncate } from './text.js';

export interface RegionWriter {
  write(text: string): void;
}

const CURSOR_UP = (count: number): string => (count > 0 ? `\u001b[${count}A` : '');
const CLEAR_LINE = '\r\u001b[2K';

export class LiveRegion {
  private renderedLines: string[] = [];

  constructor(private readonly writer: RegionWriter) {}

  get lineCount(): number {
    return this.renderedLines.length;
  }

  /** Redraw the region, moving the cursor up to its first line first. */
  render(lines: readonly string[], width: number, force = false, ellipsis = '…'): void {
    const next = lines.map((line) => truncate(line.replace(/\r?\n/g, ' '), width, ellipsis));

    if (
      !force &&
      next.length === this.renderedLines.length &&
      next.every((line, index) => line === this.renderedLines[index])
    ) {
      return;
    }

    let output = CURSOR_UP(this.renderedLines.length);
    for (const line of next) {
      output += `${CLEAR_LINE}${line}\n`;
    }
    // Blank any leftover lines from a taller previous frame, then move back up
    // so the cursor sits directly below the new frame. Without this the cursor
    // ends up (old height - new height) rows too low and the next redraw's
    // cursor-up falls short, leaving a copy of the top of the frame behind.
    const leftover = this.renderedLines.length - next.length;
    for (let index = 0; index < leftover; index += 1) {
      output += `${CLEAR_LINE}\n`;
    }
    output += CURSOR_UP(Math.max(0, leftover));

    this.writer.write(output);
    this.renderedLines = next;
  }

  /** Erase the live region and leave the cursor where it started. */
  clear(): void {
    if (this.renderedLines.length === 0) return;
    let output = CURSOR_UP(this.renderedLines.length);
    for (let index = 0; index < this.renderedLines.length; index += 1) {
      output += `${CLEAR_LINE}\n`;
    }
    this.writer.write(output);
    this.renderedLines = [];
  }

  /** Keep the current frame on screen but forget its height. */
  detach(): void {
    this.renderedLines = [];
  }
}
