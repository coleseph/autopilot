/**
 * The support console's queue of held employer jobs (T-968 part 4b, docs/design/T-968.md section 5).
 * Both `staff_*` functions check that the actor is an active admin with a security key; the console
 * passes the id from its own session. They return what the employer published and what the checks
 * matched: no member of the organisation and no candidate.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface HeldJobRow {
  readonly id: string;
  readonly orgName: string;
  readonly domain: string | null;
  /** The organisation is verified now; a job of one that is not waits however staff decide. */
  readonly verified: boolean;
  readonly title: string;
  readonly description: string;
  readonly remotePolicy: 'onsite' | 'hybrid' | 'remote';
  readonly remoteCountries: readonly string[];
  readonly pay: { min: number; max: number; currency: string; period: string } | null;
  readonly revision: number;
  readonly holdCodes: readonly string[];
  readonly findings: unknown;
  readonly schema: unknown;
  readonly places: readonly {
    readonly id: string;
    readonly name: string;
    readonly region: string | null;
    readonly country: string;
    readonly lat: number;
    readonly lon: number;
  }[];
  readonly heldSince: Date;
}

type HeldJobResult = 'cleared' | 'sent_back' | 'not_clearable' | 'stale';

export interface HeldJobsStaffTx {
  /** The held jobs, longest waiting first. Throws 42501 for anyone but an active admin with a key. */
  listHeldJobs(actorId: string, limit: number): Promise<HeldJobRow[]>;
  /**
   * `clear` sends the job through every check again with its present codes let through for this very
   * revision; `send_back` makes it a draft and leaves the codes for the employer. Audited for staff
   * and for the organisation. Throws 42501 as above, 23514 for a reason outside the lists.
   */
  decideHeldJob(
    actorId: string,
    input: {
      readonly jobId: string;
      readonly revision: number;
      readonly decision: 'clear' | 'send_back';
      readonly reason: string;
    },
  ): Promise<HeldJobResult>;
}

type RowDb = {
  id: string;
  org_name: string;
  domain: string | null;
  verified: boolean;
  title: string;
  description: string;
  remote_policy: HeldJobRow['remotePolicy'];
  remote_countries: string[];
  pay_min: string | null;
  pay_max: string | null;
  pay_currency: string | null;
  pay_period: string | null;
  revision: number;
  hold_codes: string[];
  hold_findings: unknown;
  schema: unknown;
  places: HeldJobRow['places'];
  updated_at: Date | string;
};

const toRow = (r: RowDb): HeldJobRow => ({
  id: r.id,
  orgName: r.org_name,
  domain: r.domain,
  verified: r.verified,
  title: r.title,
  description: r.description,
  remotePolicy: r.remote_policy,
  remoteCountries: r.remote_countries,
  pay:
    r.pay_min === null || r.pay_max === null || r.pay_currency === null || r.pay_period === null
      ? null
      : {
          min: Number(r.pay_min),
          max: Number(r.pay_max),
          currency: r.pay_currency,
          period: r.pay_period,
        },
  revision: r.revision,
  holdCodes: r.hold_codes,
  findings: r.hold_findings,
  schema: r.schema,
  places: r.places,
  heldSince: new Date(r.updated_at),
});

export function heldJobsStaffTx(tx: Pick<Tx, 'execute'>): HeldJobsStaffTx {
  return {
    async listHeldJobs(actorId, limit) {
      const res = await tx.execute<RowDb>(
        sql`select * from staff_held_jobs(${actorId}::uuid, ${limit}::integer)`,
      );
      return res.rows.map(toRow);
    },
    async decideHeldJob(actorId, input) {
      const res = await tx.execute<{ r: HeldJobResult }>(
        sql`select staff_decide_held_job(${actorId}::uuid, ${input.jobId}::uuid, ${input.revision}::integer,
                                         ${input.decision}, ${input.reason}) as r`,
      );
      const r = res.rows[0]?.r;
      if (r === undefined) throw new Error('staff_decide_held_job returned no row');
      return r;
    },
  };
}
