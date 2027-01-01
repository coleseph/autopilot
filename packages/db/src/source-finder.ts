/**
 * Persistence for the crawler that finds new job sources (T-971 D2, D3). Call inside
 * withSystemTx(scope 'discovery'); no network I/O inside that transaction.
 *
 * A finder only ever writes `source_candidates` and its own `source_finder_runs` row: nothing here
 * touches `company_boards` or `jobs`. A run is its own lease. Every write of a run goes through
 * `saveFinderProgress` or `stopFinderRun` first, in the same transaction as the candidates it
 * proposes, so a run that another worker took over throws `FinderLeaseLost` and writes nothing.
 */
import { sql } from 'drizzle-orm';
import { clockAt } from './crawl-hold.js';
import type { Tx } from './tx.js';

export type FinderName = 'common_crawl' | 'homepage' | 'posting_link';
export type FinderStopReason = 'done' | 'requests' | 'bytes' | 'time' | 'lease_lost' | 'error';

/** One sighting of a source: the key and its address come from `sourceOf`, never from raw input. */
export interface CandidateProposal {
  readonly key: string;
  readonly url: string;
  readonly finder: FinderName | 'user' | 'employer' | 'directory' | 'board_move';
  /** Where it was seen. For a person's submission: the address built from the key, nothing typed. */
  readonly evidenceUrl?: string | undefined;
  readonly companyHint?: string | undefined;
  readonly foundByUser?: boolean | undefined;
}

export interface ProposeResult {
  /** New candidate rows. */
  readonly proposed: number;
  /** Keys that were candidates already: their seen count went up. */
  readonly seenAgain: number;
  /** Keys that are boards already: nothing was written for them. */
  readonly known: number;
}

type Folded = CandidateProposal & { seen: number };

function fold(proposals: readonly CandidateProposal[]): Folded[] {
  const byKey = new Map<string, Folded>();
  for (const p of proposals) {
    const have = byKey.get(p.key);
    if (have === undefined) byKey.set(p.key, { ...p, seen: 1 });
    else have.seen += 1;
  }
  return [...byKey.values()];
}

/**
 * Proposes each key once, however often and in whatever form it was seen (D2): a new key becomes a
 * `proposed` row, a key that is a candidate already has its seen count raised, and a key that is a
 * board already is skipped with one indexed lookup for the batch.
 */
export async function proposeCandidates(
  tx: Tx,
  proposals: readonly CandidateProposal[],
  now?: Date | null,
): Promise<ProposeResult> {
  const folded = fold(proposals);
  if (folded.length === 0) return { proposed: 0, seenAgain: 0, known: 0 };
  const rows = folded.map((p) => ({
    key: p.key,
    url: p.url,
    finder: p.finder,
    evidence_url: p.evidenceUrl ?? null,
    company_hint: p.companyHint?.slice(0, 200) ?? null,
    found_by_user: p.foundByUser === true,
    seen: p.seen,
  }));
  const r = await tx.execute<{ inserted: boolean }>(sql`
    WITH input AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS t(key text, url text, finder text, evidence_url text, company_hint text,
             found_by_user boolean, seen int)
    )
    INSERT INTO source_candidates
      (source_key, url, finder, found_at, evidence_url, company_hint, found_by_user,
       next_check_at, seen_count, last_seen_at)
    SELECT i.key, i.url, i.finder, ${clockAt(now)}, i.evidence_url, i.company_hint,
           i.found_by_user, ${clockAt(now)}, i.seen, ${clockAt(now)}
      FROM input i
     WHERE NOT EXISTS (SELECT 1 FROM company_boards b WHERE b.source_key = i.key)
    ON CONFLICT (source_key) DO UPDATE
      SET seen_count = source_candidates.seen_count + EXCLUDED.seen_count,
          last_seen_at = EXCLUDED.last_seen_at
    RETURNING (xmax = 0) AS inserted`);
  const proposed = r.rows.filter((x) => x.inserted).length;
  return {
    proposed,
    seenAgain: r.rows.length - proposed,
    known: folded.length - r.rows.length,
  };
}

/** Thrown when a run's write finds the run finished or held by another worker: nothing was written. */
export class FinderLeaseLost extends Error {
  readonly code = 'lease_lost';
  constructor(readonly runId: string) {
    super('source finder run lease lost');
    this.name = 'FinderLeaseLost';
  }
}

export interface FinderRun {
  readonly id: string;
  readonly finder: FinderName;
  readonly worker: string;
  /** Where the last run of this finder stopped; null on the first run. */
  readonly cursor: unknown;
}

export interface FinderProgress {
  readonly cursor: unknown;
  readonly requests: number;
  readonly bytes: number;
}

/**
 * Starts a run of `finder` unless one is under way. A run whose lease ran out is closed as
 * `lease_lost` first, and its holder's next write fails. The new run starts from the cursor the
 * last run saved, so a finder resumes where it stopped (D3).
 */
export async function startFinderRun(
  tx: Tx,
  input: {
    readonly finder: FinderName;
    readonly worker: string;
    readonly leaseSeconds: number;
    readonly now?: Date | null | undefined;
  },
): Promise<FinderRun | null> {
  const now = clockAt(input.now);
  await tx.execute(sql`
    UPDATE source_finder_runs SET stopped_at = ${now}, stop_reason = 'lease_lost'
     WHERE finder = ${input.finder} AND stopped_at IS NULL AND lease_until <= ${now}`);
  const r = await tx.execute<{ id: string; cursor: unknown }>(sql`
    INSERT INTO source_finder_runs (finder, cursor, started_at, leased_by, lease_until)
    SELECT ${input.finder},
           (SELECT p.cursor FROM source_finder_runs p
             WHERE p.finder = ${input.finder} AND p.cursor IS NOT NULL
             ORDER BY p.started_at DESC, p.id DESC LIMIT 1),
           ${now}, ${input.worker}, ${now} + make_interval(secs => ${input.leaseSeconds})
    ON CONFLICT (finder) WHERE stopped_at IS NULL DO NOTHING
    RETURNING id, cursor`);
  const row = r.rows[0];
  if (row === undefined) return null;
  return { id: row.id, finder: input.finder, worker: input.worker, cursor: row.cursor ?? null };
}

/**
 * Saves where the run is and renews its lease. Call it first in the transaction that also writes
 * what the step found: when the run was taken over it throws and the transaction rolls back.
 */
export async function saveFinderProgress(
  tx: Tx,
  run: FinderRun,
  progress: FinderProgress,
  leaseSeconds: number,
  now?: Date | null,
): Promise<void> {
  const r = await tx.execute(sql`
    UPDATE source_finder_runs
       SET cursor = ${JSON.stringify(progress.cursor)}::jsonb, requests = ${progress.requests},
           bytes = ${progress.bytes},
           lease_until = ${clockAt(now)} + make_interval(secs => ${leaseSeconds})
     WHERE id = ${run.id} AND leased_by = ${run.worker} AND stopped_at IS NULL`);
  if ((r.rowCount ?? 0) === 0) throw new FinderLeaseLost(run.id);
}

/** Ends the run with why it stopped and what it used. Fenced like every other write of the run. */
export async function stopFinderRun(
  tx: Tx,
  run: FinderRun,
  reason: Exclude<FinderStopReason, 'lease_lost'>,
  progress: FinderProgress,
  now?: Date | null,
): Promise<void> {
  const r = await tx.execute(sql`
    UPDATE source_finder_runs
       SET cursor = ${JSON.stringify(progress.cursor)}::jsonb, requests = ${progress.requests},
           bytes = ${progress.bytes}, stopped_at = ${clockAt(now)}, stop_reason = ${reason},
           lease_until = NULL
     WHERE id = ${run.id} AND leased_by = ${run.worker} AND stopped_at IS NULL`);
  if ((r.rowCount ?? 0) === 0) throw new FinderLeaseLost(run.id);
}

/** When the finder last ended a run with `done`, for cadences that slow down once a pass is over. */
export async function lastFinderDone(tx: Tx, finder: FinderName): Promise<Date | null> {
  const r = await tx.execute<{ at: string | null }>(sql`
    SELECT max(stopped_at)::text AS at FROM source_finder_runs
     WHERE finder = ${finder} AND stop_reason = 'done'`);
  const at = r.rows[0]?.at;
  return at == null ? null : new Date(at);
}

export type CompanyToScan = { readonly id: string; readonly domain: string };

/**
 * Companies the homepage finder visits: a domain and no live board. A company a person added is
 * left out, so nothing found on a homepage can be traced to a person (review condition 5).
 */
export async function companiesWithoutBoard(
  tx: Tx,
  afterId: string | null,
  limit: number,
): Promise<CompanyToScan[]> {
  const r = await tx.execute<CompanyToScan>(sql`
    SELECT c.id, lower(c.domain) AS domain
      FROM companies c
     WHERE c.domain IS NOT NULL AND c.domain <> '' AND c.added_by_user_id IS NULL
       AND (${afterId}::uuid IS NULL OR c.id > ${afterId}::uuid)
       AND NOT EXISTS (SELECT 1 FROM company_boards b
                        WHERE b.company_id = c.id AND b.retired_at IS NULL)
     ORDER BY c.id LIMIT ${limit}`);
  return r.rows;
}

export type SeenAddress = { readonly id: string; readonly url: string };

/** Addresses of postings that came through a feed reader: some point at a hiring-system board. */
export async function feedPostingAddresses(
  tx: Tx,
  afterId: string | null,
  limit: number,
): Promise<SeenAddress[]> {
  const r = await tx.execute<SeenAddress>(sql`
    SELECT j.id, j.canonical_url AS url
      FROM jobs j JOIN company_boards b ON b.id = j.board_id
     WHERE b.discovered_via = 'feed' AND j.canonical_url IS NOT NULL
       AND (${afterId}::uuid IS NULL OR j.id > ${afterId}::uuid)
     ORDER BY j.id LIMIT ${limit}`);
  return r.rows;
}

export type DecidedAddress = SeenAddress & { readonly decidedAt: string };

/**
 * Addresses people submitted that were turned down as not a board (T-951). Only the address
 * leaves this function: the person, the company they typed and the request stay behind. Read in
 * order of decision, not of request, so a request decided late is not passed by; a decision less
 * than a minute old waits for the next run, so one still being committed is not passed by either.
 */
export async function declinedPageAddresses(
  tx: Tx,
  after: { readonly at: string; readonly id: string } | null,
  limit: number,
): Promise<DecidedAddress[]> {
  const r = await tx.execute<{ id: string; url: string; decided_at: string }>(sql`
    SELECT id, url, decided_at::text AS decided_at FROM company_page_requests
     WHERE state = 'rejected' AND reason = 'not_a_board'
       AND decided_at < now() - interval '1 minute'
       AND (${after?.at ?? null}::timestamptz IS NULL
            OR (decided_at, id) > (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid))
     ORDER BY decided_at, id LIMIT ${limit}`);
  return r.rows.map((x) => ({ id: x.id, url: x.url, decidedAt: x.decided_at }));
}
