import { describe, expect, it, vi } from 'vitest';
import { gracefulStop } from './server';

const fakeApp = (close: () => Promise<void>) => ({ close, autopilot: { draining: false } });

describe('gracefulStop (T-710 e)', () => {
  it('with nothing in flight it returns at once, well under a second (AC 4)', async () => {
    const app = fakeApp(() => Promise.resolve());
    const t0 = Date.now();
    await expect(gracefulStop(app, 25_000)).resolves.toBe(0);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(app.autopilot.draining).toBe(true);
  });

  it('waits for in-flight requests to finish, up to the ceiling', async () => {
    let finish: () => void = () => undefined;
    const app = fakeApp(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const done = vi.fn();
    const p = gracefulStop(app, 5_000).then(done);
    // The stop is waiting on the open request, not on a clock: one macrotask later it still waits.
    await new Promise<void>((r) => setImmediate(r));
    expect(done).not.toHaveBeenCalled();
    finish();
    await p;
    expect(done).toHaveBeenCalledWith(0);
  });

  it('gives up at the ceiling and reports failure', async () => {
    const app = fakeApp(() => new Promise<void>(() => undefined));
    await expect(gracefulStop(app, 30)).resolves.toBe(1);
  });

  it('reports failure when close throws', async () => {
    const app = fakeApp(() => Promise.reject(new Error('close failed')));
    await expect(gracefulStop(app, 1_000)).resolves.toBe(1);
  });
});
