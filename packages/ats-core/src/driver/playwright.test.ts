import { describe, expect, it } from 'vitest';
import {
  SCREENSHOT_ATTEMPTS,
  createPlaywrightDriver,
  type PlaywrightPageLike,
} from './playwright.js';

/** A page whose screenshot fails `failures` times, then succeeds; records every capture's options. */
function pageFailing(failures: number) {
  const shots: { fullPage: boolean; mask: string[] }[] = [];
  let settled = 0;
  const page = {
    evaluate: () => {
      settled++;
      return Promise.resolve(undefined);
    },
    waitForLoadState: () => Promise.resolve(),
    locator: (s: string) => s,
    screenshot: (o: { fullPage: boolean; mask: string[] }) => {
      shots.push({ fullPage: o.fullPage, mask: o.mask });
      if (shots.length <= failures)
        return Promise.reject(new Error('Unable to capture screenshot'));
      return Promise.resolve(Buffer.from([1, 2, 3]));
    },
  } as unknown as PlaywrightPageLike<string>;
  return { page, shots, settled: () => settled };
}

describe('playwright driver screenshot', () => {
  it('captures a full page with the masks on the first try', async () => {
    const t = pageFailing(0);
    const bytes = await createPlaywrightDriver(t.page).screenshot(['#a', '#b']);
    expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(t.shots).toEqual([{ fullPage: true, mask: ['#a', '#b'] }]);
    expect(t.settled()).toBe(1);
  });

  it('retries only the capture, settling layout before each attempt', async () => {
    const t = pageFailing(1);
    await createPlaywrightDriver(t.page).screenshot(['#a']);
    expect(t.shots.map((s) => s.fullPage)).toEqual([true, true]);
    expect(t.settled()).toBe(2);
  });

  it('falls back to the viewport on the last attempt, still masked', async () => {
    const t = pageFailing(SCREENSHOT_ATTEMPTS - 1);
    await createPlaywrightDriver(t.page).screenshot(['#s3']);
    expect(t.shots.map((s) => s.fullPage)).toEqual([true, true, false]);
    expect(t.shots.every((s) => s.mask.join() === '#s3')).toBe(true);
  });

  it('surfaces the error when every attempt fails', async () => {
    const t = pageFailing(SCREENSHOT_ATTEMPTS);
    await expect(createPlaywrightDriver(t.page).screenshot([])).rejects.toThrow(
      'Unable to capture screenshot',
    );
    expect(t.shots).toHaveLength(SCREENSHOT_ATTEMPTS);
  });
});
