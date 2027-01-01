/**
 * T-759 (ADR-0042): which route takes an application that waits in `auto_ready`. The order is
 * `explainSendRoute`'s (packages/core): the cloud runner whenever its T-959 switch is open for this
 * person and this hiring system, a paired browser or not; the person's own browser only where the
 * runner may not send; otherwise nothing is sent and the reason is kept.
 *
 * This opens nothing. Every read that fails counts as closed, and the kill switch comes first.
 */
import { AUTO_VENDORS, type AutoVendor } from '@autopilot/contracts/auto-egress';
import { explainSendRoute } from '@autopilot/core';
import {
  extensionMayClaim,
  extensionSeenAt,
  sendRouteAllows,
  type DataAccess,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';

export type LaunchRoute =
  /** The runner may start an attempt. */
  | 'runner'
  /** The person's own browser takes it (T-957); the runner starts nothing. */
  | 'browser'
  /** The kill switch is on, or could not be read. */
  | 'killed'
  /** The runner's switch is closed or unreadable for this system, and no browser can send. */
  | 'closed';

export interface RouteInput {
  readonly userId: string;
  readonly applicationId: string;
}

export interface RouteReads {
  /** The kill switch; a read error is the caller's to turn into `true`. */
  readonly killed: () => Promise<boolean>;
  /** The runner's gate for this person and application. A throw reads as closed. */
  readonly runnerOpen: () => Promise<boolean>;
  /** When the person's paired browser was last seen, if it may send this application. */
  readonly browserSeenAt: () => Promise<Date | null>;
  readonly now: () => Date;
}

const closedOnError = <T>(read: () => Promise<T>, closed: T): Promise<T> =>
  read().catch(() => closed);

/**
 * `vendor` is the hiring system of the target host (exact list), or undefined for a host on no
 * list. Such a host has no row in the route table: it goes to the runner's own refusal when the
 * runner's gate is open, and is closed otherwise.
 */
export async function chooseLaunchRoute(
  vendor: AutoVendor | undefined,
  reads: RouteReads,
): Promise<LaunchRoute> {
  if (await closedOnError(reads.killed, true)) return 'killed';
  const runnerOpen = await closedOnError(reads.runnerOpen, false);
  // The browser is only asked when the runner may not send: the runner goes first.
  const seenAt = runnerOpen ? null : await closedOnError(reads.browserSeenAt, null);
  if (vendor === undefined) return runnerOpen ? 'runner' : seenAt === null ? 'closed' : 'browser';
  const decision = explainSendRoute({
    formHost: vendor,
    extension: seenAt === null ? null : { lastSeenAt: seenAt, paused: false },
    runnerOpen,
    now: reads.now(),
  });
  if (decision.route === 'runner') return 'runner';
  // A paired browser that is away still takes it when it is back (T-957): the runner's gate is
  // closed either way, so nothing of ours may send meanwhile.
  if (decision.route === 'extension' || decision.reason === 'extension_away') return 'browser';
  return 'closed';
}

const isVendor = (v: string | null): v is AutoVendor =>
  v !== null && (AUTO_VENDORS as readonly string[]).includes(v);

/**
 * The production reader of the runner's gate: the T-959 switch of the application's hiring system,
 * route `runner`, read in the person's own transaction. A system the runner does not serve, an
 * application that is not the person's, or any error is closed.
 */
export function isRunnerRouteOpen(
  data: DataAccess,
): (userId: string, applicationId: string) => Promise<boolean> {
  return (userId, applicationId) =>
    data.withUserTx(userId, async (tx) => {
      const rows = await tx.execute<{ ats: string | null }>(
        sql`SELECT ats FROM applications WHERE id = ${applicationId} AND user_id = ${userId}`,
      );
      const ats = rows.rows[0]?.ats ?? null;
      if (!isVendor(ats)) return false;
      return (await sendRouteAllows(tx, ats, 'runner')).allowed;
    });
}

/** When a browser that may send this application was last seen; null when none may. */
export function browserSeenAt(data: DataAccess, input: RouteInput): Promise<Date | null> {
  return data.withUserTx(input.userId, async (tx) =>
    (await extensionMayClaim(tx, input)).allowed ? extensionSeenAt(tx, input.userId) : null,
  );
}
