/**
 * The stored half of the model's second opinion on a match (T-979, docs/design/T-979.md D1, D3, D8).
 * The answer itself stays in `matches.components.rerank`; beside it the row keeps the key of what the
 * answer was about, the number of tries that brought no answer, and the time of the last try.
 *
 * These three columns are written by two functions only, `saveRerank` and `clearReranks`; a test
 * over the source fails when any other statement names them, so a later change to `saveMatches` can
 * never reset the tries. Everything runs in the caller's transaction and names the user, so RLS and
 * the filter both hold.
 */
import type { Component } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from './tx.js';

const StoredComponent = z.object({
  value: z.number().min(0).max(1).nullable(),
  note: z.string().max(400),
});

export interface StoredRerankRow {
  readonly jobId: string;
  readonly key: string | null;
  readonly tries: number;
  /** The last try, on the database clock, in epoch milliseconds. */
  readonly triedAtMs: number | null;
  /** The stored answer; null when there is none or it does not parse (D3: no parse is no answer). */
  readonly answer: Component | null;
}

/**
 * The profile's matches that carry a key, with what the key stands for. The caller reads the
 * person's consent first and passes nothing here without it (D8): this function does not know the
 * current disclosure version.
 */
export async function loadStoredReranks(
  tx: Tx,
  userId: string,
  profileId: string,
  jobIds?: readonly string[],
): Promise<Map<string, StoredRerankRow>> {
  const only =
    jobIds === undefined
      ? sql``
      : sql`AND job_id IN (${sql.join(
          jobIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`;
  const r = await tx.execute<{
    job_id: string;
    rerank_key: string | null;
    rerank_tries: number | null;
    tried_ms: string | null;
    rerank: unknown;
  }>(sql`
    SELECT job_id, rerank_key, rerank_tries,
           (extract(epoch FROM rerank_tried_at) * 1000)::bigint::text AS tried_ms,
           components -> 'rerank' AS rerank
      FROM matches
     WHERE user_id = ${userId} AND profile_id = ${profileId} AND rerank_key IS NOT NULL ${only}`);
  const out = new Map<string, StoredRerankRow>();
  for (const row of r.rows) {
    const parsed = StoredComponent.safeParse(row.rerank);
    const answer =
      parsed.success && parsed.data.value !== null
        ? { value: parsed.data.value, note: parsed.data.note }
        : null;
    out.set(row.job_id, {
      jobId: row.job_id,
      key: answer === null && !parsed.success ? null : row.rerank_key,
      tries: row.rerank_tries ?? 0,
      triedAtMs: row.tried_ms === null ? null : Number(row.tried_ms),
      answer,
    });
  }
  return out;
}

/**
 * The database clock now, in epoch milliseconds: `rerank_tried_at` is written with it, so the
 * 24-hour wait of D5 is measured on one clock.
 */
export async function databaseNowMs(tx: Tx): Promise<number> {
  const r = await tx.execute<{ ms: string }>(
    sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS ms`,
  );
  return Number(r.rows[0]?.ms ?? 0);
}

export interface RerankOutcome {
  readonly jobId: string;
  /** The key of what was sent (D4 step 5), not of what is current when this is saved. */
  readonly key: string;
  /** True: the model answered and `components.rerank` was written by saveMatches. */
  readonly answered: boolean;
}

/**
 * Records, per job, that a try happened: an answer resets the tries to 0; no answer adds one for
 * the same key and starts at one for a new key. The match row is found by profile and job, so a row
 * that went away in the meantime is simply not written. Returns how many rows changed.
 */
export async function saveRerank(
  tx: Tx,
  userId: string,
  profileId: string,
  outcomes: readonly RerankOutcome[],
): Promise<number> {
  if (outcomes.length === 0) return 0;
  const res = await tx.execute(sql`
    UPDATE matches m
       SET rerank_key = o.key,
           rerank_tries = CASE WHEN o.answered THEN 0
                               WHEN m.rerank_key IS NOT DISTINCT FROM o.key
                                    THEN least(coalesce(m.rerank_tries, 0) + 1, 3)
                               ELSE 1 END,
           rerank_tried_at = now()
      FROM jsonb_to_recordset(${JSON.stringify(
        outcomes.map((o) => ({ job_id: o.jobId, key: o.key, answered: o.answered })),
      )}::jsonb) AS o(job_id uuid, key text, answered boolean)
     WHERE m.user_id = ${userId} AND m.profile_id = ${profileId} AND m.job_id = o.job_id`);
  return res.rowCount ?? 0;
}

/**
 * Consent withdrawn (D8): the answer is a model's words about this person, so it goes. Every match
 * of the person gets `rerank` back to "not reranked" and loses its key, tries and time. The score
 * number keeps the few points the answer gave it until the next run writes it again, which the
 * caller asks for. Returns how many matches held a key.
 */
export async function clearReranks(tx: Tx, userId: string): Promise<number> {
  const res = await tx.execute(sql`
    UPDATE matches
       SET components = jsonb_set(components, '{rerank}',
                                  '{"value": null, "note": "not reranked"}'::jsonb),
           rerank_key = NULL, rerank_tries = NULL, rerank_tried_at = NULL
     WHERE user_id = ${userId}
       AND (rerank_key IS NOT NULL OR (components -> 'rerank' ->> 'value') IS NOT NULL)`);
  return res.rowCount ?? 0;
}
