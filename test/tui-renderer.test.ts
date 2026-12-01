import { describe, expect, it } from 'vitest';

/* eslint-disable no-control-regex */
import { LiveRegion } from '../src/tui/renderer.js';
import { visibleWidth } from '../src/tui/text.js';

function writer(): { chunks: string[]; write: (text: string) => void; text: () => string } {
  const chunks: string[] = [];
  return {
    chunks,
    write: (text: string) => {
      chunks.push(text);
    },
    text: () => chunks.join(''),
  };
}

describe('LiveRegion', () => {
  it('draws lines and moves up by the previous height on redraw', () => {
    const out = writer();
    const region = new LiveRegion(out);
    region.render(['one', 'two'], 20);
    region.render(['three', 'four'], 20);
    expect(out.text()).toContain('\u001b[2A');
    expect(out.text()).toContain('one');
    expect(out.text()).toContain('three');
  });

  it('clears stale lines when the region shrinks', () => {
    const out = writer();
    const region = new LiveRegion(out);
    region.render(['one', 'two', 'three'], 20);
    out.chunks.length = 0;
    region.render(['only'], 20);
    expect(out.text()).toContain('\r\u001b[2K');
    expect(out.text().match(/\r\u001b\[2K/g)?.length).toBe(3);
  });

  it('skips identical frames', () => {
    const out = writer();
    const region = new LiveRegion(out);
    region.render(['same'], 20);
    const length = out.chunks.length;
    region.render(['same'], 20);
    expect(out.chunks.length).toBe(length);
  });

  it('truncates lines to the viewport width', () => {
    const out = writer();
    const region = new LiveRegion(out);
    region.render(['x'.repeat(50)], 10);
    expect(
      visibleWidth(out.text().split('\r\u001b[2K')[1]?.split('\n')[0] ?? '')
    ).toBeLessThanOrEqual(10);
  });

  it('clears the region and resets its height', () => {
    const out = writer();
    const region = new LiveRegion(out);
    region.render(['one', 'two'], 20);
    region.clear();
    expect(region.lineCount).toBe(0);
    out.chunks.length = 0;
    region.render(['new'], 20);
    expect(out.text()).not.toMatch(/^\u001b\[\d+A/);
    expect(out.text()).toContain('new');
  });

  it('detaches without erasing the frame', () => {
    const out = writer();
    const region = new LiveRegion(out);
    region.render(['one'], 20);
    const before = out.text();
    region.detach();
    expect(region.lineCount).toBe(0);
    expect(out.text()).toBe(before);
  });
});
