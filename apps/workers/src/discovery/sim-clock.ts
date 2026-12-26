/**
 * A simulated clock for the lane tests (T-950 AC 1 and AC 3): every sleep, timer and "now" of the
 * lane loops, the host limiter and the shared budget reads this one clock. Time moves only when
 * nothing else can: when no database call is in flight and the loops have made no progress over a
 * few yields, the clock jumps to the next event. A simulated hour then costs only the real time of
 * the work done in it.
 */
import type { DataAccess } from '@autopilot/db';
import type { LaneClock } from './lane-loop.js';

interface Event {
  readonly at: number;
  readonly fire: () => void;
}

export class SimClock {
  private t: number;
  private nextId = 0;
  private readonly events = new Map<number, Event>();
  private busy = 0;
  private epoch = 0;

  constructor(startMs: number) {
    this.t = startMs;
  }

  /** The simulated time, in epoch milliseconds. */
  get nowMs(): number {
    return this.t;
  }

  private schedule(at: number, fire: () => void): number {
    this.nextId += 1;
    this.epoch += 1;
    this.events.set(this.nextId, { at, fire });
    return this.nextId;
  }

  /** The sources' `Clock` (politeness limiter, shared budget, robots cache). */
  readonly ms = {
    now: (): number => this.t,
    sleep: (ms: number): Promise<void> =>
      new Promise<void>((resolve) => {
        this.schedule(this.t + Math.max(0, ms), resolve);
      }),
  };

  /** The lane loops' clock. */
  readonly lane: LaneClock = {
    now: () => new Date(this.t),
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const id = this.schedule(this.t + Math.max(0, ms), () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
        const onAbort = (): void => {
          this.events.delete(id);
          resolve();
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    setTimeout: (fn, ms) => this.schedule(this.t + Math.max(0, ms), fn),
    clearTimeout: (handle) => {
      this.events.delete(handle as number);
    },
  };

  /** Counts a data facade's transactions as work in flight, so time never jumps under one. */
  track(data: DataAccess): DataAccess {
    return {
      ...data,
      withSystemTx: async (request, fn) => {
        this.busy += 1;
        this.epoch += 1;
        try {
          return await data.withSystemTx(request, fn);
        } finally {
          this.busy -= 1;
          this.epoch += 1;
        }
      },
    };
  }

  private async quiet(): Promise<void> {
    for (;;) {
      const before = this.epoch;
      for (let i = 0; i < 4; i += 1) await new Promise<void>((r) => setImmediate(r));
      if (this.busy === 0 && this.epoch === before) return;
    }
  }

  /** Fires every event due at the earliest time and moves the clock there; false with none left. */
  private step(): boolean {
    let at = Infinity;
    for (const e of this.events.values()) at = Math.min(at, e.at);
    if (at === Infinity) return false;
    this.t = Math.max(this.t, at);
    for (const [id, e] of [...this.events]) {
      if (e.at <= this.t) {
        this.events.delete(id);
        e.fire();
      }
    }
    return true;
  }

  /** Runs the simulation until `done()` or `limitMs` of simulated time have passed. */
  async run(done: () => boolean, limitMs: number): Promise<void> {
    const end = this.t + limitMs;
    for (;;) {
      await this.quiet();
      if (done() || this.t >= end) return;
      if (!this.step()) return;
    }
  }

  /** Runs until `whenQuiet()` is true at a quiet moment (a state the test wants to look at). */
  async runUntilQuiet(
    whenQuiet: () => Promise<boolean> | boolean,
    limitMs: number,
  ): Promise<boolean> {
    const end = this.t + limitMs;
    for (;;) {
      await this.quiet();
      if (await whenQuiet()) return true;
      if (this.t >= end || !this.step()) return false;
    }
  }
}
