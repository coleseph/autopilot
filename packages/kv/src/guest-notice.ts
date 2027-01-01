/**
 * Which AI notice a visitor without an account has seen (T-863 D5). The API writes the record and the
 * model gateway reads it, so both take it from here.
 */
import { z } from 'zod';
import type { KvStore } from './types.js';

/** What we keep about a visitor lives this long after their last action (doc 21 section 5). */
export const GUEST_IDLE_SECONDS = 86_400;

/** The line under the box, or the one at the resume button. */
type GuestNoticeKind = 'message' | 'resume';

const NoticeRecord = z.strictObject({
  message: z.number().int().positive().nullable(),
  resume: z.number().int().positive().nullable(),
});

/** The notice record of a visitor, kept beside their key for as long as the key (D5). */
export interface GuestNotice {
  /** True when the current version is recorded for this kind of call. Throws when unreadable. */
  allows(guestId: string, kind: GuestNoticeKind): Promise<boolean>;
  /** Records the current version, once the caller has checked that it is the one the page showed; the resume button has a line of its own. */
  record(guestId: string, kind: GuestNoticeKind): Promise<void>;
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
          ? { message: seen?.message ?? null, resume: version }
          : { message: version, resume: seen?.resume ?? null };
      await kv.set(key(guestId), JSON.stringify(next), GUEST_IDLE_SECONDS);
    },
    touch: (guestId) => kv.touch(key(guestId), GUEST_IDLE_SECONDS),
    drop: async (guestId) => {
      await kv.delete(key(guestId));
    },
  };
}
