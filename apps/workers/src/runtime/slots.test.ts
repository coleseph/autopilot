/** Worker slot lease keeper and sweeper (T-702), on a virtual clock and a fake store. */
import type { SlotLease } from '@autopilot/db';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { describe, expect, it, vi } from 'vitest';
import {
  acquireSlot,
  SLOT_LEASE_MS,
  SLOT_LOST_EVENT,
  SLOT_RECOVERED_EVENT,
  SlotUnavailableError,
  startSlotSweeper,
  type SlotStore,
  type Timers,
} from './slots.js';

/** A virtual monotonic clock: timers fire in order as `advance` moves time, microtasks drained between. */
class VirtualTimers implements Timers {
  private t = 0;
  private seq = 0;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  now = (): number => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.pending.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown): void => {
    this.pending.delete(h as number);
  };
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      await flush();
      const next = [...this.pending.entries()]
        .filter(([, v]) => v.at <= end)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (next === undefined) break;
      this.pending.delete(next[0]);
      this.t = Math.max(this.t, next[1].at);
      next[1].fn();
    }
    this.t = end;
    await flush();
  }
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const LEASE: SlotLease = { role: 'general', slot: 1, leaseId: 'lease-1' };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function fakeStore(over: Partial<SlotStore> = {}): SlotStore & { calls: string[] } {
  const calls: string[] = [];
  const rec =
    <T>(name: string, value: T) =>
    (): Promise<T> => {
      calls.push(name);
      return Promise.resolve(value);
    };
  return {
    calls,
    acquire: rec('acquire', LEASE as SlotLease | undefined),
    renew: rec('renew', true),
    release: rec('release', true),
    claimOrphan: rec('claim', undefined as SlotLease | undefined),
    finishSweep: rec('finish', true),
    ...over,
  };
}

describe('acquiring a slot', () => {
  it('retries while every slot is held, then takes the one that frees up', async () => {
    const timers = new VirtualTimers();
    let tries = 0;
    const store = fakeStore({
      acquire: () => Promise.resolve(++tries < 3 ? undefined : LEASE),
    });
    const held = await acquireSlot({ store, log, onLost: vi.fn(), timers }, async (ms) => {
      await timers.advance(ms);
    });
    expect(tries).toBe(3);
    expect(held.slot).toBe(1);
    await held.release();
  });

  it('gives up after waitMs so the task fails to start', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore({ acquire: () => Promise.resolve(undefined) });
    await expect(
      acquireSlot(
        { store, log, onLost: vi.fn(), timers, waitMs: 10_000, retryMs: 2_000 },
        async (ms) => {
          await timers.advance(ms);
        },
      ),
    ).rejects.toBeInstanceOf(SlotUnavailableError);
  });
});

describe('holding a slot', () => {
  it('renews every 10 s and never loses it while renewals succeed', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore();
    const onLost = vi.fn();
    const held = await acquireSlot({ store, log, onLost, timers });
    await timers.advance(10 * 60_000);
    expect(onLost).not.toHaveBeenCalled();
    expect(store.calls.filter((c) => c === 'renew').length).toBeGreaterThanOrEqual(55);
    await held.release();
  });

  it('stops at once when the lease is reported lost', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore({ renew: () => Promise.resolve(false) });
    const onLost = vi.fn();
    await acquireSlot({ store, log, onLost, timers });
    await timers.advance(10_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost.mock.calls[0]?.[0]).toMatch(/no longer held/);
  });

  it('a renewal that hangs neither fails nor succeeds: the holder still stops 20 s before the lease ends, before anyone can take the slot', async () => {
    const timers = new VirtualTimers();
    let n = 0;
    const store = fakeStore({
      // Two renewals succeed, then every one hangs forever.
      renew: () => (++n <= 2 ? Promise.resolve(true) : new Promise<boolean>(() => undefined)),
    });
    const lostAt: number[] = [];
    await acquireSlot({ store, log, onLost: () => lostAt.push(timers.now()), timers });
    await timers.advance(SLOT_LEASE_MS * 3);
    expect(lostAt).toHaveLength(1);
    // The last good renewal was sent at t=20 s (sends at 10, 20, 30...): its deadline is 20 + 60 - 20 = 60 s.
    const lastGoodSentAt = 20_000;
    const takeoverNotBefore = lastGoodSentAt + SLOT_LEASE_MS + 10_000;
    expect(lostAt[0]).toBe(lastGoodSentAt + SLOT_LEASE_MS - 20_000);
    expect(lostAt[0]).toBeLessThan(takeoverNotBefore);
  });

  it('keeps trying after a failed renewal, and the deadline ends it if none ever succeeds', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore({ renew: () => Promise.reject(new Error('database down')) });
    const onLost = vi.fn();
    await acquireSlot({ store, log, onLost, timers });
    await timers.advance(39_000);
    expect(onLost).not.toHaveBeenCalled();
    await timers.advance(2_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalled();
  });

  it('releases the slot once, stops renewing, and never reports a loss afterwards', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore();
    const onLost = vi.fn();
    const held = await acquireSlot({ store, log, onLost, timers });
    await held.release();
    await held.release();
    const renewals = store.calls.filter((c) => c === 'renew').length;
    await timers.advance(5 * 60_000);
    expect(store.calls.filter((c) => c === 'release')).toHaveLength(1);
    expect(store.calls.filter((c) => c === 'renew')).toHaveLength(renewals);
    expect(onLost).not.toHaveBeenCalled();
  });

  it('a failed release is only logged: the lease runs out by itself', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore({ release: () => Promise.reject(new Error('down')) });
    const held = await acquireSlot({ store, log, onLost: vi.fn(), timers });
    await expect(held.release()).resolves.toBeUndefined();
  });
});

describe('the orphan sweep', () => {
  it('recovers the slot it claimed, then finishes it', async () => {
    const timers = new VirtualTimers();
    const order: string[] = [];
    const store = fakeStore({
      claimOrphan: () => {
        order.push('claim');
        return Promise.resolve({ role: 'general', slot: 3, leaseId: 'sweep-1' });
      },
      finishSweep: () => {
        order.push('finish');
        return Promise.resolve(true);
      },
    });
    const recover = vi.fn((slot: number) => {
      order.push(`recover-${String(slot)}`);
      return Promise.resolve(2);
    });
    const sweeper = startSlotSweeper({ store, log, recover, timers });
    expect(await sweeper.sweepOnce()).toBe(true);
    expect(order).toEqual(['claim', 'recover-3', 'finish']);
    expect(log.warn).toHaveBeenCalledWith(
      'recovered an orphaned worker slot',
      expect.objectContaining({ event: 'worker.slot.recovered', slot: 3, count: 2 }),
    );
    await sweeper.stop();
  });

  it('does nothing when no slot is orphaned, and does not finish a sweep whose recovery failed', async () => {
    const timers = new VirtualTimers();
    const none = startSlotSweeper({ store: fakeStore(), log, recover: vi.fn(), timers });
    expect(await none.sweepOnce()).toBe(false);
    await none.stop();

    const finish = vi.fn(() => Promise.resolve(true));
    const failing = startSlotSweeper({
      store: fakeStore({
        claimOrphan: () => Promise.resolve({ role: 'general', slot: 2, leaseId: 's' }),
        finishSweep: finish,
      }),
      log,
      recover: () => Promise.reject(new Error('engine down')),
      timers,
    });
    expect(await failing.sweepOnce()).toBe(true);
    expect(finish).not.toHaveBeenCalled();
    await failing.stop();
  });

  it('sweeps on a timer and stops cleanly', async () => {
    const timers = new VirtualTimers();
    const store = fakeStore();
    const sweeper = startSlotSweeper({ store, log, recover: vi.fn(), timers, everyMs: 60_000 });
    await timers.advance(5 * 60_000);
    const claims = store.calls.filter((c) => c === 'claim').length;
    expect(claims).toBeGreaterThanOrEqual(3);
    await sweeper.stop();
    await timers.advance(5 * 60_000);
    expect(store.calls.filter((c) => c === 'claim')).toHaveLength(claims);
  });
});

describe('log events the alarms filter on', () => {
  it('match the metric event names', () => {
    expect(SLOT_RECOVERED_EVENT).toBe(METRIC_EVENTS.workerSlotRecovered);
    expect(SLOT_LOST_EVENT).toBe(METRIC_EVENTS.workerSlotLost);
  });
});
