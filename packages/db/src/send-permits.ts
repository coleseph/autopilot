/**
 * One-use send permits for the browser extension (T-957 D2 to D4, docs/design/T-957.md). Everything
 * runs under the signed-in user's scope.
 *
 * - `issueSendPermit` moves the attempt `bundle_served -> permit_issued` and stores the hash of 32
 *   random bytes, bound to the attempt, the paired browser, the host, the apply URL's path and the
 *   environment, for 60 seconds. The caller has run every send rule first. The database holds
 *   the same conditions (trigger `send_permits_insert` and both guards).
 * - `checkSendPermit` answers the precise reason a permit is not good, for the audit row. The API
 *   tells its caller nothing but "no". It locks the row, so a withdrawal or a second redemption on
 *   another connection waits and then sees the final state.
 * - `revokeSendPermits` burns what is unused, for a withdrawal, a pause or a closed route. The
 *   redemption reads every rule again as well; this is the second lock on the same door.
 */
import { randomBytes } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import { hashAttemptToken, type ParsedAttemptToken } from './auto-attempts.js';
import { autoAttempts } from './schema/applying.js';
import { sendPermits } from './schema/send-permits.js';
import type { SendAts } from './send-routes.js';
import type { Tx } from './tx.js';

const SEND_PERMIT_TTL_SECONDS = 60;

export interface PermitPage {
  /** Lower-case host with port. */
  readonly host: string;
  readonly path: string;
}

export interface IssuedPermit {
  readonly permit: string;
  readonly expiresAt: Date;
}

/** Null when the attempt is not this browser's, not at `bundle_served`, or over. */
export async function issueSendPermit(
  tx: Tx,
  token: ParsedAttemptToken & { readonly pairingId: string },
  bind: PermitPage & { readonly env: string; readonly checkClass: 'none' | 'passive' },
): Promise<IssuedPermit | null> {
  const mine = await tx
    .select({ id: autoAttempts.id })
    .from(autoAttempts)
    .where(
      and(
        eq(autoAttempts.id, token.attemptId),
        eq(autoAttempts.userId, token.userId),
        eq(autoAttempts.tokenHash, token.hash),
        eq(autoAttempts.pairingId, token.pairingId),
        eq(autoAttempts.state, 'bundle_served'),
        gt(autoAttempts.expiresAt, sql`now()`),
      ),
    )
    .for('update');
  if (mine.length === 0) return null;
  const permit = randomBytes(32).toString('base64url');
  const rows = await tx
    .insert(sendPermits)
    .values({
      userId: token.userId,
      attemptId: token.attemptId,
      pairingId: token.pairingId,
      permitHash: hashAttemptToken(permit),
      targetHost: bind.host,
      pathPrefix: bind.path,
      env: bind.env,
      checkClass: bind.checkClass,
      expiresAt: sql`now() + make_interval(secs => ${SEND_PERMIT_TTL_SECONDS})`,
    })
    .returning({ expiresAt: sendPermits.expiresAt });
  const row = rows[0];
  if (row === undefined) throw new Error('permit insert returned no row');
  // The permit first: the database lets an attempt reach `permit_issued` only when it has one.
  await tx
    .update(autoAttempts)
    .set({ state: 'permit_issued' })
    .where(eq(autoAttempts.id, token.attemptId));
  return { permit, expiresAt: row.expiresAt };
}

export const PERMIT_DEFECTS = [
  'permit_unknown',
  'permit_other_attempt',
  'permit_other_browser',
  'permit_used',
  'permit_revoked',
  'permit_expired',
  'permit_other_page',
  'permit_other_env',
] as const;
export type PermitDefect = (typeof PERMIT_DEFECTS)[number];

/** True when `path` is the bound path or below it, by whole segments. */
export function underPath(path: string, prefix: string): boolean {
  const base = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return path === prefix || `${path}/` === base || path.startsWith(base);
}

/** Reads the permit under a row lock and says what is wrong with it; null means it is good. */
export async function checkSendPermit(
  tx: Tx,
  token: ParsedAttemptToken & { readonly pairingId: string },
  permit: string,
  page: PermitPage & { readonly env: string },
): Promise<PermitDefect | null> {
  const rows = await tx
    .select({
      attemptId: sendPermits.attemptId,
      pairingId: sendPermits.pairingId,
      state: sendPermits.state,
      host: sendPermits.targetHost,
      path: sendPermits.pathPrefix,
      env: sendPermits.env,
      live: sql<boolean>`${sendPermits.expiresAt} > clock_timestamp()`,
    })
    .from(sendPermits)
    .where(
      and(
        eq(sendPermits.userId, token.userId),
        eq(sendPermits.permitHash, hashAttemptToken(permit)),
      ),
    )
    .for('update');
  const row = rows[0];
  if (row === undefined) return 'permit_unknown';
  if (row.attemptId !== token.attemptId) return 'permit_other_attempt';
  if (row.pairingId !== token.pairingId) return 'permit_other_browser';
  if (row.state === 'used') return 'permit_used';
  if (row.state === 'revoked') return 'permit_revoked';
  if (row.state !== 'issued' || !row.live) return 'permit_expired';
  if (row.host !== page.host || !underPath(page.path, row.path)) return 'permit_other_page';
  if (row.env !== page.env) return 'permit_other_env';
  return null;
}

/** issued -> used, before the attempt moves to `submit_intent`. False when another call was first or the time ran out. */
export async function useSendPermit(tx: Tx, attemptId: string): Promise<boolean> {
  const rows = await tx
    .update(sendPermits)
    .set({ state: 'used', usedAt: sql`now()` })
    .where(
      and(
        eq(sendPermits.attemptId, attemptId),
        eq(sendPermits.state, 'issued'),
        gt(sendPermits.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .returning({ id: sendPermits.id });
  return rows.length === 1;
}

/** The systems a browser sends to; a job written in the app has no host of its own (T-969). */
type HostedAts = Exclude<SendAts, 'autopilot'>;
const HOSTS_OF: Readonly<Record<HostedAts, string>> = {
  greenhouse: 'greenhouse.io',
  lever: 'lever.co',
  ashby: 'ashbyhq.com',
};

/** Burns the signed-in user's unused permits: one attempt's, one hiring system's, or all. */
export async function revokeSendPermits(
  tx: Tx,
  userId: string,
  only: { readonly attemptId?: string; readonly ats?: HostedAts } = {},
): Promise<number> {
  const domain = only.ats === undefined ? undefined : HOSTS_OF[only.ats];
  const rows = await tx
    .update(sendPermits)
    .set({ state: 'revoked' })
    .where(
      and(
        eq(sendPermits.userId, userId),
        eq(sendPermits.state, 'issued'),
        only.attemptId === undefined ? undefined : eq(sendPermits.attemptId, only.attemptId),
        domain === undefined
          ? undefined
          : sql`(${sendPermits.targetHost} = ${domain} OR ${sendPermits.targetHost} LIKE ${`%.${domain}`})`,
      ),
    )
    .returning({ id: sendPermits.id });
  return rows.length;
}

/** T-759: the runner's places ride on this entry point; index.ts is at its line limit. */
export * from './runner-slots.js';
