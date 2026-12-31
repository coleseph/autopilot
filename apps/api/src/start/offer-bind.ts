/**
 * Ties a browser's visitor to the sign-in that began with their cookie (T-869 D1). Nothing here can fail a
 * sign-in or hold it up: without an answer in time the person is signed in and has no offer.
 */
import { createHmac } from 'node:crypto';
import type { StartState } from '@autopilot/contracts';
import { GUEST_IDLE_SECONDS, type KvStore } from '@autopilot/kv';
import { safeEqual } from '../auth/cookies';
import type { OfferBinding } from './offer-types';
import type { Guest, GuestSessions } from './session';

/** Each half of a sign-in waits this long for the offer and then goes on without one. */
const WAIT_MS = 500;

export const offerName = (sid: string): string => `guest-offer:${sid}`;
export const isEmpty = (state: StartState): boolean => Object.keys(state.facts).length === 0;

/** `fallback` when `work` fails or takes too long. */
async function inTime<T>(
  work: Promise<T>,
  fallback: T,
  failed: (err: unknown) => void,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback);
    }, WAIT_MS);
  });
  const safe = work.catch((err: unknown) => {
    failed(err);
    return fallback;
  });
  try {
    return await Promise.race([safe, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function createBinding(
  deps: {
    readonly isOpen: () => Promise<boolean>;
    readonly sessions: Pick<GuestSessions, 'find' | 'read'>;
    readonly kv: KvStore;
    readonly markKey: string;
  },
  failed: (err: unknown) => void,
): OfferBinding {
  const { sessions, kv } = deps;
  const markOf = (guest: Guest): string =>
    createHmac('sha256', deps.markKey).update(`guest-offer:${guest.id}`).digest('base64url');

  const mark = async (token: string): Promise<string | null> => {
    const guest = (await deps.isOpen()) ? await sessions.find(token) : null;
    return guest && markOf(guest);
  };
  const bind = async (token: string, expected: string, sid: string): Promise<boolean> => {
    const guest = (await deps.isOpen()) ? await sessions.find(token) : null;
    if (guest === null || !safeEqual(expected, markOf(guest))) return false;
    if (isEmpty((await sessions.read(guest)).state)) return false;
    await kv.set(offerName(sid), guest.id, GUEST_IDLE_SECONDS);
    return true;
  };

  return {
    mark: (token) => (token === null ? Promise.resolve(null) : inTime(mark(token), null, failed)),
    bind: ({ token, mark: expected, sid }) =>
      token === null || expected === undefined
        ? Promise.resolve(false)
        : inTime(bind(token, expected, sid), false, failed),
  };
}
