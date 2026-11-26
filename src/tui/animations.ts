/**
 * tui/animations.ts
 *
 * A restrained 10 fps frame clock. It only advances the spinner and startup
 * reveal; it never performs validation work. One interval is used for the
 * whole session and is cleared on every exit path.
 */

export const FRAME_INTERVAL_MS = 100;

export class FrameClock {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly intervalMs: number;
  private readonly onTick: () => void;

  constructor(onTick: () => void, intervalMs = FRAME_INTERVAL_MS) {
    this.onTick = onTick;
    this.intervalMs = intervalMs;
  }

  get running(): boolean {
    return this.timer !== undefined;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      this.onTick();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Text spinner fallback for the non-animated path. */
export const STATIC_RUNNING_MARKER = '▸';
