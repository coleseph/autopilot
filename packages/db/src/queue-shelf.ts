/**
 * The job card's posting facts, and the jobs a person kept or skipped (T-852). Reads and writes run
 * in the caller's user transaction (RLS); every query still names the user.
 */
import { sql } from 'drizzle-orm';
import { paySql } from './pay.js';
import { boardVisibleTo } from './board-visibility.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import type { Tx } from './tx.js';

const DAY_MS = 86_400_000;

/** Rows per window of the queue read (T-715): the ranker works on the best 100 by fit. */
export const QUEUE_WINDOW = 100;

/** T-852: what the posting itself says, shown on the card before anything else. */
export interface PostingFacts {
  readonly location: string | null;
  readonly workStyle: 'onsite' | 'hybrid' | 'remote' | null;
  readonly pay: {
    readonly min: number | null;
    readonly max: number | null;
    readonly currency: string | null;
    readonly period: 'year' | 'month' | 'hour' | null;
    /** T-830: the figures as the posting wrote them, for an hourly or monthly job. */
    readonly original: { readonly min: number; readonly max: number } | null;
  } | null;
  /** T-830: full_time, part_time, contract, internship or temporary, when the posting or its title says. */
  readonly employmentType: string | null;
  readonly url: string | null;
  /** The posting's board belongs to the company it names (T-894 D5), read now, not at scoring. */
  readonly companyConfirmed: boolean;
}

export type FactColumns = {
  location: string | null;
  remote_type: string | null;
  comp_min: number | null;
  comp_max: number | null;
  comp_currency: string | null;
  comp_period: string | null;
  pay_orig_min: number | null;
  pay_orig_max: number | null;
  employment_type: string | null;
  canonical_url: string | null;
  company_confirmed: boolean;
  components: unknown;
  saved_at: string | null;
};

export const factColumns = sql.raw(`j.location, j.remote_type, ${paySql('min', 'j')} AS comp_min,
           ${paySql('max', 'j')} AS comp_max, j.comp_currency, j.comp_period, j.canonical_url,
           j.pay_orig_min::float8 AS pay_orig_min, j.pay_orig_max::float8 AS pay_orig_max,
           j.employment_type,
           NOT EXISTS (SELECT 1 FROM company_boards cf WHERE cf.id = j.board_id
                          AND cf.confirmed_via IS NULL) AS company_confirmed`);

const oneOf = <T extends string>(all: readonly T[], v: string | null): T | null =>
  all.find((a) => a === v) ?? null;

/** Only a web address can be offered as a link; anything else a source sent is dropped. */
function webUrl(v: string | null): string | null {
  if (v === null || !URL.canParse(v)) return null;
  const { protocol } = new URL(v);
  return protocol === 'https:' || protocol === 'http:' ? v : null;
}

/** A card shows at most this many of a posting's places, then how many more there are (T-830). */
const CARD_PLACES = 3;
export function placesLine(raw: string | null): string | null {
  if (raw === null) return null;
  const places = raw.split('; ').filter((p) => p !== '');
  if (places.length <= CARD_PLACES) return raw;
  return `${places.slice(0, CARD_PLACES).join('; ')} and ${String(places.length - CARD_PLACES)} more`;
}

export function factsFrom(r: FactColumns): PostingFacts {
  return {
    location: placesLine(r.location),
    workStyle: oneOf(['onsite', 'hybrid', 'remote'], r.remote_type),
    pay:
      r.comp_min === null && r.comp_max === null
        ? null
        : {
            min: r.comp_min,
            max: r.comp_max,
            currency: r.comp_currency,
            period: oneOf(['year', 'month', 'hour'], r.comp_period),
            original:
              r.pay_orig_min === null || r.pay_orig_max === null
                ? null
                : { min: r.pay_orig_min, max: r.pay_orig_max },
          },
    employmentType: r.employment_type,
    url: webUrl(r.canonical_url),
    companyConfirmed: r.company_confirmed,
  };
}

export const ageFrom = (posted: string | null, now: Date): number | null =>
  posted === null
    ? null
    : Math.max(0, Math.floor((now.getTime() - new Date(posted).getTime()) / DAY_MS));

/** T-852: how long a skip can be undone. */
export const UNSKIP_DAYS = 30;

export type ShelfKind = 'saved' | 'skipped';

/** When a match was skipped. A skip with no time recorded counts from the row's last change. */
const skippedAt = sql`coalesce(m.skipped_at, m.updated_at)`;

/** T-952: an application on any copy of the role hides the role. `m` is the match. */
export const notApplied = (userId: string) => sql`NOT EXISTS (SELECT 1 FROM applications a2
                        WHERE a2.user_id = ${userId}
                          AND (a2.job_id = m.job_id
                               OR a2.job_id IN (SELECT d.id FROM jobs d WHERE d.duplicate_of = m.job_id)))`;

export interface ShelfRow {
  readonly matchId: string;
  readonly jobId: string;
  readonly title: string;
  readonly company: string | null;
  /** Null when the job no longer matches the profile's hard filters. */
  readonly fit: number | null;
  readonly ageDays: number | null;
  readonly facts: PostingFacts;
  readonly components: unknown;
  readonly savedAt: Date | null;
  readonly skippedAt: Date | null;
}

/**
 * T-852: the jobs a profile kept, or skipped in the last 30 days, newest first. Closed jobs,
 * reported postings and jobs already applied to are left out. At most one window of rows.
 */
export async function loadShelf(
  tx: Tx,
  userId: string,
  profileId: string,
  kind: ShelfKind,
  now: Date,
): Promise<ShelfRow[]> {
  const since = new Date(now.getTime() - UNSKIP_DAYS * DAY_MS).toISOString();
  const which =
    kind === 'saved'
      ? sql`m.saved_at IS NOT NULL AND m.status <> 'skipped'`
      : sql`m.status = 'skipped' AND ${skippedAt} >= ${since}`;
  const at = kind === 'saved' ? sql`m.saved_at` : skippedAt;
  const res = await tx.execute<
    FactColumns & {
      match_id: string;
      job_id: string;
      title: string;
      company: string | null;
      score: number | null;
      posted: string | null;
      skipped_at: string | null;
    }
  >(sql`
    SELECT m.id AS match_id, m.job_id, j.title, c.name AS company, m.score,
           coalesce(j.posted_at, j.first_seen_at)::text AS posted, ${factColumns}, m.components,
           m.saved_at::text AS saved_at,
           CASE WHEN m.status = 'skipped' THEN ${skippedAt}::text END AS skipped_at
    FROM matches m
    JOIN jobs j ON j.id = m.job_id
    LEFT JOIN companies c ON c.id = j.company_id
    WHERE m.user_id = ${userId} AND m.profile_id = ${profileId} AND ${which}
      AND j.closed_at IS NULL AND j.duplicate_of IS NULL
      AND ${notApplied(userId)}
      AND NOT EXISTS (SELECT 1 FROM posting_reports r
                      WHERE r.user_id = ${userId} AND r.job_id = m.job_id)
      AND ${notAutoFlagged('j')}
        AND ${boardVisibleTo('j', userId)}
    ORDER BY ${at} DESC, m.job_id
    LIMIT ${QUEUE_WINDOW}`);
  return res.rows.map((r) => ({
    matchId: r.match_id,
    jobId: r.job_id,
    title: r.title,
    company: r.company,
    fit: r.score,
    ageDays: ageFrom(r.posted, now),
    facts: factsFrom(r),
    components: r.components,
    savedAt: r.saved_at === null ? null : new Date(r.saved_at),
    skippedAt: r.skipped_at === null ? null : new Date(r.skipped_at),
  }));
}

/** Keeps a job for later, or stops keeping it. Saving again keeps the first time. */
export async function setMatchSaved(
  tx: Tx,
  userId: string,
  matchId: string,
  saved: boolean,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE matches SET saved_at = CASE WHEN ${saved} THEN coalesce(saved_at, now()) END
    WHERE id = ${matchId} AND user_id = ${userId}
    RETURNING id`);
  return res.rows.length > 0;
}

/**
 * Undoes a skip made in the last 30 days. Already back in the queue counts as done. A skipped
 * match is never marked `filtered`, so a job brought back can fail the profile's hard filters,
 * with its old score, until the next match run.
 */
export async function unskipMatch(
  tx: Tx,
  userId: string,
  matchId: string,
  now: Date,
): Promise<boolean> {
  const since = new Date(now.getTime() - UNSKIP_DAYS * DAY_MS).toISOString();
  const res = await tx.execute(sql`
    UPDATE matches m SET status = 'scored', skip_reason = NULL, skipped_at = NULL, updated_at = now()
    WHERE m.id = ${matchId} AND m.user_id = ${userId}
      AND (m.status = 'scored' OR (m.status = 'skipped' AND ${skippedAt} >= ${since}))
    RETURNING m.id`);
  return res.rows.length > 0;
}
