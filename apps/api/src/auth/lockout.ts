/** Soft, time-based lockout (T-103 section 7). Passkey sign-in is never gated here. */
import { AppError } from '@autopilot/contracts';
import { hmac } from './cookies.js';
import type { AuthServices } from './services.js';

export interface LimitRule {
  readonly scope: string;
  readonly limit: number;
  readonly windowSeconds: number;
}

export const RULES = {
  stepUpVerify: { scope: 'stepup', limit: 10, windowSeconds: 3600 },
  extensionRefresh: { scope: 'extrefresh', limit: 20, windowSeconds: 3600 },
  /** Per user, like the extension's (T-901 T6). */
  mobileRefresh: { scope: 'mobrefresh', limit: 20, windowSeconds: 3600 },
  /** Per pairing: bad refresh proofs (T-901 T2b). A stolen token cannot be tried forever. */
  mobileProof: { scope: 'mobproof', limit: 10, windowSeconds: 3600 },
  callbackFailure: { scope: 'cbfail', limit: 10, windowSeconds: 3600 },
  /** T-991: sign-ups refused for want of a code. Checked only when no account was found. */
  inviteRefused: { scope: 'invitefail', limit: 10, windowSeconds: 3600 },
} as const satisfies Record<string, LimitRule>;

const BASE_LOCK_SECONDS = 15 * 60;
const MAX_LOCK_SECONDS = 4 * 60 * 60;

/** Lock duration doubles from 15 minutes to a 4 hour ceiling. */
export function lockSeconds(level: number): number {
  return Math.min(BASE_LOCK_SECONDS * 2 ** Math.max(0, level - 1), MAX_LOCK_SECONDS);
}

const keyFor = (s: AuthServices, rule: LimitRule, subject: string) =>
  `${rule.scope}:${hmac(s.secrets.lockoutKey, subject)}`;

/** Throws rate_limited while the subject is locked. Call before doing the work. */
export async function assertNotLocked(
  s: AuthServices,
  rule: LimitRule,
  subject: string,
): Promise<void> {
  const until = await s.kv.get(`lock:${keyFor(s, rule, subject)}`);
  if (until !== null) throw new AppError('rate_limited', 'Too many attempts. Try again later.');
}

/** Counts one failure; past the limit it locks the subject and reports it. Returns true when it locked. */
export async function recordFailure(
  s: AuthServices,
  rule: LimitRule,
  subject: string,
  onLock: (seconds: number) => Promise<void>,
): Promise<boolean> {
  const key = keyFor(s, rule, subject);
  const count = await s.kv.incr(`fail:${key}`, rule.windowSeconds);
  if (count <= rule.limit) return false;
  const level = await s.kv.incr(`lvl:${key}`, 24 * 3600);
  const seconds = lockSeconds(level);
  await s.kv.set(`lock:${key}`, String(s.now() + seconds * 1000), seconds);
  await s.kv.delete(`fail:${key}`);
  await onLock(seconds);
  return true;
}
