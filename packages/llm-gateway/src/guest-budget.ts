/**
 * What a visitor without an account may spend (T-863 D5 and D7), over the shared key store and
 * Postgres. Per visitor and per address in the key store, then one pot for all visitors in Postgres.
 * Everything is checked before the model is called, and a store that does not answer means no call.
 */
import { closeGuestBudget, reserveGuestBudget, type DataAccess, type Tx } from '@autopilot/db';
import type { KvStore } from '@autopilot/kv';
import { withSystemTrace } from '@autopilot/observability';
import * as z from 'zod/v4';
import type { BudgetHold } from './budget.js';
import type { GuestBudgetPort, GuestCallKind, GuestNoticePort, GuestPorts } from './guest.js';
import { createLimiter } from './resilience.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A visitor's record lives this long after their last action (doc 21 section 5). */
export const GUEST_IDLE_SECONDS = 86_400;

const count = (dflt: number) => z.number().int().min(0).max(100_000).default(dflt);
export const GuestLimits = z.strictObject({
  /** Per visitor, in 24 hours. */
  messageCalls: count(12),
  resumeCalls: count(1),
  /** Different visitors with a model call from one address, in an hour. */
  addressVisitors: count(30),
  /**
   * Per address, in 24 hours. At the usual price of a call (about one cent for a message, ten for a
   * resume) each is about a tenth of the pot, so one address cannot empty it for everybody else.
   */
  addressMessageCalls: count(300),
  addressResumeCalls: count(25),
  /** The pot of all visitors, per UTC day, in micro-dollars. Zero turns the model off for them. */
  dailyMicros: z.number().int().min(0).max(1_000_000_000).default(25_000_000),
});
export type GuestLimits = z.infer<typeof GuestLimits>;

/** The pot of all visitors. */
export interface GuestPot {
  /** Null when the worst case no longer fits. */
  reserve(worstMicros: number, limitMicros: number): Promise<BudgetHold | null>;
  settle(hold: BudgetHold, actualMicros: number): Promise<void>;
  release(hold: BudgetHold): Promise<void>;
}

export function createDbGuestPot(data: DataAccess): GuestPot {
  // A root trace of its own: the audit row must not carry the id that the access log has beside the address.
  const run = <T>(reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    withSystemTrace('guest_model_call', (trace) =>
      data.withSystemTx({ scope: 'llm_guest', reason, trace }, fn),
    );
  return {
    reserve: (worstMicros, limitMicros) =>
      run('budget hold for a visitor', async (tx) => {
        const r = await reserveGuestBudget(tx, { worstMicros, limitMicros });
        return r.ok ? { id: r.reservationId, userId: null } : null;
      }),
    settle: (hold, actualMicros) =>
      run('settle a visitor hold', (tx) =>
        closeGuestBudget(tx, { reservationId: hold.id, actualMicros }),
      ),
    release: (hold) =>
      run('release a visitor hold', (tx) =>
        closeGuestBudget(tx, { reservationId: hold.id, actualMicros: null }),
      ),
  };
}

/**
 * The visitor first, then the address, then the pot. A refusal later in the row leaves the earlier
 * counts as they are: it can only cost the caller calls that would have been refused as well.
 */
export function createGuestBudget(deps: {
  readonly kv: KvStore;
  readonly pot: GuestPot;
  readonly limits: GuestLimits;
}): GuestBudgetPort {
  const { kv, pot, limits } = deps;
  const under = async (key: string, max: number): Promise<boolean> =>
    max > 0 && (await kv.hit(key, DAY_MS)).count <= max;
  return {
    async reserve({ guest, kind, worstMicros }) {
      const { address } = guest;
      if (address === null) return { ok: false, denied: 'address' };
      const own = kind === 'resume' ? limits.resumeCalls : limits.messageCalls;
      if (!(await under(`guest-calls:${kind}:${guest.id}`, own)))
        return { ok: false, denied: 'guest' };
      const known = await kv.claimMembers(
        `guest-address:${address}`,
        [guest.id],
        limits.addressVisitors,
        HOUR_MS,
      );
      if (known.length === 0) return { ok: false, denied: 'address' };
      const shared = kind === 'resume' ? limits.addressResumeCalls : limits.addressMessageCalls;
      if (!(await under(`guest-address-calls:${kind}:${address}`, shared)))
        return { ok: false, denied: 'address' };
      const hold = await pot.reserve(worstMicros, limits.dailyMicros);
      return hold === null ? { ok: false, denied: 'pot' } : { ok: true, hold };
    },
    settle: (hold, actualMicros) => pot.settle(hold, actualMicros),
    release: (hold) => pot.release(hold),
  };
}

const NoticeRecord = z.strictObject({
  message: z.number().int().positive(),
  resume: z.number().int().positive().nullable(),
});

/** The notice record of a visitor, kept beside their key for as long as the key (D5). */
export interface GuestNotice extends GuestNoticePort {
  /** Records the current version, once the caller has checked that it is the one the page showed; the resume button has a line of its own. */
  record(guestId: string, kind: GuestCallKind): Promise<void>;
  /** Moves the expiry with every action of the visitor, like their key (W2 on #871). */
  touch(guestId: string): Promise<boolean>;
  /** Part of "Clear everything". */
  drop(guestId: string): Promise<void>;
}

export function createGuestNotice(deps: {
  readonly kv: KvStore;
  /** The current version (START_NOTICE in packages/contracts). A record of another one counts as none. */
  readonly version: number;
}): GuestNotice {
  const { kv, version } = deps;
  const key = (guestId: string) => `guest-notice:${guestId}`;
  const load = async (guestId: string) => {
    const raw = await kv.get(key(guestId));
    return raw === null ? null : NoticeRecord.parse(JSON.parse(raw));
  };
  return {
    async allows(guestId, kind) {
      const seen = await load(guestId);
      return seen?.[kind] === version;
    },
    async record(guestId, kind) {
      const seen = await load(guestId).catch(() => null); // an unreadable record is replaced
      const next =
        kind === 'resume'
          ? { message: seen?.message ?? version, resume: version }
          : { message: version, resume: seen?.resume ?? null };
      await kv.set(key(guestId), JSON.stringify(next), GUEST_IDLE_SECONDS);
    },
    touch: (guestId) => kv.touch(key(guestId), GUEST_IDLE_SECONDS),
    drop: async (guestId) => {
      await kv.delete(key(guestId));
    },
  };
}

/** The `guests` dependency of the gateway. */
export function createGuestPorts(deps: {
  readonly kv: KvStore;
  readonly pot: GuestPot;
  readonly notice: GuestNoticePort;
  readonly limits: GuestLimits;
}): GuestPorts {
  return {
    notice: deps.notice,
    budget: createGuestBudget(deps),
    limiter: createLimiter({ maxConcurrent: 4, maxQueueMs: 2_000 }),
  };
}
