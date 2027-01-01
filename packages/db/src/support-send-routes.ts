/**
 * T-959 part 3: the admin console's read view of the send routes, split from support.ts for the
 * file-length limit. Read only: one definer, `support_send_routes` (migration 0137), which returns
 * the switch, each part of the pilot record, the last health row and the hold of every hiring
 * system and route. Counts, dates, enums and the deployed commit; no user, attempt or answer.
 * Nothing here changes a route.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** An open route with no health row and no change of its own for this long reads as closed. */
export const ROUTE_HOLD_HOURS = 48;
/** What the pilot record needs (send_route_record_complete, migration 0107). */
export const PILOT_RECORD = {
  censusSample: 150,
  censusDays: 90,
  runs: 20,
  passiveRuns: 5,
} as const;

export interface SendRouteView {
  readonly ats: string;
  readonly route: string;
  readonly audience: string;
  readonly passiveChecks: boolean;
  readonly closedReason: string | null;
  readonly closedAt: Date | null;
  readonly changedAt: Date;
  /** Whether a pilot owner is set; never who. */
  readonly ownerSet: boolean;
  readonly deployedCommit: string | null;
  readonly census: {
    readonly sample: number;
    readonly measuredOn: string;
    readonly ok: boolean;
  } | null;
  /** The owner's last runs since the last close, at most 20, and how many of them were ok. */
  readonly runs: { readonly counted: number; readonly ok: number; readonly passive: number };
  /** A review of the deployed commit recorded after the 20th ok run. */
  readonly reviewOk: boolean;
  readonly recordComplete: boolean;
  readonly health: { readonly at: Date; readonly decision: string } | null;
  /** Since when the route reads as closed for want of a health row; null when it is not held. */
  readonly heldSince: Date | null;
}

export interface SendRoutesSupportTx {
  /** Admin role only. Throws 42501 for anyone but an active administrator. */
  listSendRoutes(): Promise<SendRouteView[]>;
}

const day = (d: Date | string): string =>
  typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
const at = (d: Date | string | null): Date | null => (d === null ? null : new Date(d));

export function sendRoutesSupportTx(tx: Pick<Tx, 'execute'>): SendRoutesSupportTx {
  return {
    async listSendRoutes() {
      const res = await tx.execute<{
        ats: string;
        route: string;
        audience: string;
        passive_checks: boolean;
        closed_reason: string | null;
        closed_at: Date | string | null;
        changed_at: Date | string;
        owner_set: boolean;
        deployed_commit: string | null;
        census_sample: number | null;
        census_measured_on: Date | string | null;
        census_ok: boolean;
        runs: number;
        runs_ok: number;
        runs_passive: number;
        review_ok: boolean;
        record_complete: boolean;
        health_at: Date | string | null;
        health_decision: string | null;
        held_since: Date | string | null;
      }>(sql`select * from support_send_routes()`);
      return res.rows.map((r) => ({
        ats: r.ats,
        route: r.route,
        audience: r.audience,
        passiveChecks: r.passive_checks,
        closedReason: r.closed_reason,
        closedAt: at(r.closed_at),
        changedAt: new Date(r.changed_at),
        ownerSet: r.owner_set,
        deployedCommit: r.deployed_commit,
        census:
          r.census_sample === null || r.census_measured_on === null
            ? null
            : { sample: r.census_sample, measuredOn: day(r.census_measured_on), ok: r.census_ok },
        runs: { counted: r.runs, ok: r.runs_ok, passive: r.runs_passive },
        reviewOk: r.review_ok,
        recordComplete: r.record_complete,
        health:
          r.health_at === null || r.health_decision === null
            ? null
            : { at: new Date(r.health_at), decision: r.health_decision },
        heldSince: at(r.held_since),
      }));
    },
  };
}
