/**
 * An organisation's jobs and application forms (T-968 part 3, docs/design/T-968.md section 7). Runs in
 * the transaction `withEmployerTx` opened, as `autopilot_employer`: row security keeps every read and
 * write to the current organisation, and lets only owners and recruiters write. A write the policies
 * refuse changes no row and answers null or false, which the API turns into 404. Status, versions and
 * the live form change only through the definers of migrations 0120 and 0140.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type EmployerJobStatus = 'draft' | 'checking' | 'listed' | 'held' | 'closed';
export type EmployerJobWorkplace = 'onsite' | 'hybrid' | 'remote';
export type EmployerPayPeriod = 'hour' | 'month' | 'year';

export interface EmployerJobSummaryRow {
  readonly id: string;
  readonly title: string;
  readonly status: EmployerJobStatus;
  readonly closingAt: Date | null;
  readonly closedAt: Date | null;
  readonly liveVersion: number | null;
  readonly updatedAt: Date;
}

export interface EmployerJobRow extends EmployerJobSummaryRow {
  readonly description: string;
  readonly placeIds: readonly string[];
  readonly remotePolicy: EmployerJobWorkplace;
  readonly remoteCountries: readonly string[];
  readonly pay: {
    readonly min: number;
    readonly max: number;
    readonly currency: string;
    readonly period: EmployerPayPeriod;
    readonly minAnnual: number;
    readonly maxAnnual: number;
  } | null;
  readonly holdCodes: readonly string[];
  /** The stored draft form, as saved: callers parse it. Null when none was saved. */
  readonly draft: unknown;
}

export interface EmployerJobEdit {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly placeIds?: readonly string[] | undefined;
  readonly remotePolicy?: EmployerJobWorkplace | undefined;
  readonly remoteCountries?: readonly string[] | undefined;
  readonly pay?:
    | {
        readonly min: number;
        readonly max: number;
        readonly currency: string;
        readonly period: EmployerPayPeriod;
      }
    | null
    | undefined;
  readonly closingAt?: Date | null | undefined;
}

/** Drafts one organisation may hold at once, so an unverified one cannot fill the store. */
export const EMPLOYER_MAX_DRAFTS = 200;
export const EMPLOYER_LIST_MAX = 500;

export async function employerRows<T>(tx: Tx, query: SQL): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}

export const employerDate = (v: string | null): Date | null => (v === null ? null : new Date(v));

export async function employerJobAudit(
  tx: Tx,
  action: string,
  subject: { readonly kind: string; readonly id: string },
  trace: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT employer_record_audit(${action}, ${subject.kind}, ${subject.id}, ${trace})`,
  );
}

type SummaryDb = {
  id: string;
  title: string;
  status: EmployerJobStatus;
  closing_at: string | null;
  closed_at: string | null;
  live_n: number | null;
  updated_at: string;
};

const SUMMARY = sql`j.id, j.title, j.status, j.closing_at::text, j.closed_at::text, v.n AS live_n, j.updated_at::text`;
const summaryOf = (r: SummaryDb): EmployerJobSummaryRow => ({
  id: r.id,
  title: r.title,
  status: r.status,
  closingAt: employerDate(r.closing_at),
  closedAt: employerDate(r.closed_at),
  liveVersion: r.live_n,
  updatedAt: new Date(r.updated_at),
});

/** The organisation's jobs, newest first. */
export async function employerJobList(tx: Tx): Promise<EmployerJobSummaryRow[]> {
  const rows = await employerRows<SummaryDb>(
    tx,
    sql`SELECT ${SUMMARY} FROM employer_jobs j
          LEFT JOIN employer_form_versions v ON v.id = j.live_form_version_id
         ORDER BY j.created_at DESC, j.id DESC LIMIT ${EMPLOYER_LIST_MAX}`,
  );
  return rows.map(summaryOf);
}

/** A new draft, or `too_many_drafts`. */
export async function employerJobCreate(
  tx: Tx,
  input: { readonly orgId: string; readonly createdBy: string; readonly title: string },
  trace: string,
): Promise<{ readonly id: string } | 'too_many_drafts'> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('employer_job_create:' || ${input.orgId}, 0))`,
  );
  const [count] = await employerRows<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM employer_jobs WHERE status = 'draft'`,
  );
  if ((count?.n ?? 0) >= EMPLOYER_MAX_DRAFTS) return 'too_many_drafts';
  const [row] = await employerRows<{ id: string }>(
    tx,
    sql`INSERT INTO employer_jobs (org_id, title, created_by)
        VALUES (${input.orgId}, ${input.title}, ${input.createdBy}) RETURNING id`,
  );
  if (row === undefined) throw new Error('employer job insert returned no row');
  await employerJobAudit(tx, 'job.create', { kind: 'employer_job', id: row.id }, trace);
  return row;
}

type JobDb = SummaryDb & {
  description: string;
  place_ids: string[];
  remote_policy: EmployerJobWorkplace;
  remote_countries: string[];
  pay_min: string | null;
  pay_max: string | null;
  pay_currency: string | null;
  pay_period: EmployerPayPeriod | null;
  pay_min_annual: string | null;
  pay_max_annual: string | null;
  hold_codes: string[];
  draft: unknown;
};

/**
 * One job with its draft form, or null. `lock` holds the row for the rest of the transaction, so a
 * publish compiles the form and places it checked.
 */
export async function employerJobGet(
  tx: Tx,
  jobId: string,
  opts: { readonly lock?: boolean } = {},
): Promise<EmployerJobRow | null> {
  const [r] = await employerRows<JobDb>(
    tx,
    sql`SELECT ${SUMMARY}, j.description, j.place_ids, j.remote_policy, j.remote_countries,
               j.pay_min::text, j.pay_max::text, j.pay_currency, j.pay_period,
               j.pay_min_annual::text, j.pay_max_annual::text, j.hold_codes, d.draft
          FROM employer_jobs j
          LEFT JOIN employer_form_versions v ON v.id = j.live_form_version_id
          LEFT JOIN employer_form_drafts d ON d.job_id = j.id
         WHERE j.id = ${jobId} ${opts.lock === true ? sql`FOR UPDATE OF j` : sql``}`,
  );
  if (r === undefined) return null;
  return {
    ...summaryOf(r),
    description: r.description,
    placeIds: r.place_ids,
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
            minAnnual: Number(r.pay_min_annual),
            maxAnnual: Number(r.pay_max_annual),
          },
    holdCodes: r.hold_codes,
    draft: r.draft ?? null,
  };
}

export const employerArray = (values: readonly string[], type: 'uuid' | 'text'): SQL =>
  sql`ARRAY(SELECT x FROM jsonb_array_elements_text(${JSON.stringify(values)}::jsonb) AS x)::${sql.raw(type)}[]`;

/** Changes the fields given. False when there is no such job here, or the caller may not write. */
export async function employerJobUpdate(
  tx: Tx,
  jobId: string,
  edit: EmployerJobEdit,
  trace: string,
): Promise<boolean> {
  const set: SQL[] = [];
  if (edit.title !== undefined) set.push(sql`title = ${edit.title}`);
  if (edit.description !== undefined) set.push(sql`description = ${edit.description}`);
  if (edit.placeIds !== undefined)
    set.push(sql`place_ids = ${employerArray(edit.placeIds, 'uuid')}`);
  if (edit.remotePolicy !== undefined) set.push(sql`remote_policy = ${edit.remotePolicy}`);
  if (edit.remoteCountries !== undefined)
    set.push(sql`remote_countries = ${employerArray(edit.remoteCountries, 'text')}`);
  if (edit.pay !== undefined)
    set.push(
      sql`pay_min = ${edit.pay?.min ?? null}, pay_max = ${edit.pay?.max ?? null},
          pay_currency = ${edit.pay?.currency ?? null}, pay_period = ${edit.pay?.period ?? null}`,
    );
  if (edit.closingAt !== undefined)
    set.push(sql`closing_at = ${edit.closingAt?.toISOString() ?? null}::timestamptz`);
  if (set.length === 0) return (await employerJobGet(tx, jobId)) !== null;
  const res = await tx.execute(
    sql`UPDATE employer_jobs SET ${sql.join(set, sql`, `)} WHERE id = ${jobId}`,
  );
  if ((res.rowCount ?? 0) === 0) return false;
  await employerJobAudit(tx, 'job.edit', { kind: 'employer_job', id: jobId }, trace);
  return true;
}

/** Saves the draft form of a job the caller has already read in this transaction. */
export async function employerFormSave(
  tx: Tx,
  input: {
    readonly orgId: string;
    readonly jobId: string;
    readonly updatedBy: string;
    readonly draft: unknown;
  },
  trace: string,
): Promise<void> {
  await tx.execute(
    sql`INSERT INTO employer_form_drafts (job_id, org_id, draft, updated_by)
        VALUES (${input.jobId}, ${input.orgId}, ${JSON.stringify(input.draft)}::jsonb, ${input.updatedBy})
        ON CONFLICT (job_id) DO UPDATE SET draft = EXCLUDED.draft, updated_by = EXCLUDED.updated_by`,
  );
  await employerJobAudit(tx, 'job.form_edit', { kind: 'employer_job', id: input.jobId }, trace);
}

export type PublishResult =
  | { readonly kind: 'published'; readonly versionId: string; readonly n: number }
  | { readonly kind: 'publish_cap' };

/** Publishes a compiled form (employer_publish_job). The caller has checked status, pay and places. */
export async function employerJobPublish(
  tx: Tx,
  input: {
    readonly jobId: string;
    readonly schema: unknown;
    readonly contentHash: string;
    readonly selfIdBlock: string | null;
    readonly certifies: boolean;
  },
  trace: string,
): Promise<PublishResult> {
  try {
    const [row] = await employerRows<{ version_id: string; n: number }>(
      tx,
      sql`SELECT * FROM employer_publish_job(${input.jobId}::uuid, ${JSON.stringify(input.schema)}::jsonb,
            ${input.contentHash}, ${input.selfIdBlock}, ${input.certifies}, ${trace})`,
    );
    if (row === undefined) throw new Error('employer_publish_job returned no row');
    return { kind: 'published', versionId: row.version_id, n: row.n };
  } catch (err) {
    // 54000 is the definer's own cap. The transaction is over: the caller refuses the request.
    const code =
      (err as { cause?: { code?: unknown } }).cause?.code ?? (err as { code?: unknown }).code;
    if (code === '54000') return { kind: 'publish_cap' };
    throw err;
  }
}

export type CloseResult = 'closed' | 'already_closed' | 'not_published' | 'not_found';
export async function employerJobClose(tx: Tx, jobId: string, trace: string): Promise<CloseResult> {
  const [r] = await employerRows<{ r: CloseResult }>(
    tx,
    sql`SELECT employer_close_job(${jobId}::uuid, ${trace}) AS r`,
  );
  return r?.r ?? 'not_found';
}

export type ReopenResult =
  | 'checking'
  | 'held'
  | 'not_closed'
  | 'closing_date_past'
  | 'pay_range_required'
  | 'reopen_cap'
  | 'not_found';
export async function employerJobReopen(
  tx: Tx,
  jobId: string,
  closingAt: Date | null,
  trace: string,
): Promise<ReopenResult> {
  const [r] = await employerRows<{ r: ReopenResult }>(
    tx,
    sql`SELECT employer_reopen_job(${jobId}::uuid, ${closingAt?.toISOString() ?? null}::timestamptz, ${trace}) AS r`,
  );
  return r?.r ?? 'not_found';
}
