/**
 * Reads around an organisation's jobs (T-968 part 3): published form versions, the suppressed
 * voluntary counts, and places. Same transaction and rules as employer-jobs.ts. Places come from two
 * definers, because the employer role holds no grant on the candidate product's gazetteer.
 */
import { sql } from 'drizzle-orm';
import { employerArray, employerDate, EMPLOYER_LIST_MAX, employerRows } from './employer-jobs.js';
import type { Tx } from './tx.js';

export interface EmployerPlaceRow {
  readonly id: string;
  readonly name: string;
  readonly region: string | null;
  readonly country: string;
  readonly lat: number;
  readonly lon: number;
}

export interface EmployerFormVersionRow {
  readonly id: string;
  readonly n: number;
  readonly live: boolean;
  readonly createdAt: Date;
}

type VersionDb = { id: string; n: number; live: boolean; created_at: string };
const VERSION = sql`v.id, v.n, coalesce(v.id = j.live_form_version_id, false) AS live, v.created_at::text`;
const versionOf = (r: VersionDb): EmployerFormVersionRow => ({
  id: r.id,
  n: r.n,
  live: r.live,
  createdAt: new Date(r.created_at),
});

/** A job's published forms, newest first. */
export async function employerFormVersionList(
  tx: Tx,
  jobId: string,
): Promise<EmployerFormVersionRow[]> {
  const rows = await employerRows<VersionDb>(
    tx,
    sql`SELECT ${VERSION} FROM employer_form_versions v JOIN employer_jobs j ON j.id = v.job_id
         WHERE v.job_id = ${jobId} ORDER BY v.n DESC LIMIT ${EMPLOYER_LIST_MAX}`,
  );
  return rows.map(versionOf);
}

/** One published form with the exact schema candidates answered, or null. */
export async function employerFormVersionGet(
  tx: Tx,
  jobId: string,
  versionId: string,
): Promise<(EmployerFormVersionRow & { readonly schema: unknown }) | null> {
  const [r] = await employerRows<VersionDb & { schema: unknown }>(
    tx,
    sql`SELECT ${VERSION}, v.schema FROM employer_form_versions v JOIN employer_jobs j ON j.id = v.job_id
         WHERE v.id = ${versionId} AND v.job_id = ${jobId}`,
  );
  return r === undefined ? null : { ...versionOf(r), schema: r.schema };
}

/** The suppressed voluntary counts (employer_self_id_counts, audited). The job was read already. */
export async function employerVoluntaryCounts(
  tx: Tx,
  jobId: string,
  trace: string,
): Promise<{
  readonly asOf: Date | null;
  readonly cells: readonly { block: string; question: string; answer: string; count: number }[];
}> {
  const rows = await employerRows<{
    block_version: string;
    question: string;
    answer_code: string;
    answers: number;
    as_of: string;
  }>(
    tx,
    sql`SELECT block_version, question, answer_code, answers, as_of::text
          FROM employer_self_id_counts(${jobId}::uuid, ${trace})`,
  );
  return {
    asOf: employerDate(rows[0]?.as_of ?? null),
    cells: rows.map((r) => ({
      block: r.block_version,
      question: r.question,
      answer: r.answer_code,
      count: r.answers,
    })),
  };
}

/** Places whose name starts with the text, largest first (employer_find_places). */
export async function employerPlacesFind(tx: Tx, text: string): Promise<EmployerPlaceRow[]> {
  return employerRows<EmployerPlaceRow>(
    tx,
    sql`SELECT id, name, region, country, lat, lon FROM employer_find_places(${text})`,
  );
}

/** The places with these ids, in the order given; an unknown id is left out. */
export async function employerPlacesOf(
  tx: Tx,
  ids: readonly string[],
): Promise<EmployerPlaceRow[]> {
  if (ids.length === 0) return [];
  const rows = await employerRows<EmployerPlaceRow>(
    tx,
    sql`SELECT id, name, region, country, lat, lon FROM employer_places(${employerArray(ids, 'uuid')})`,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
