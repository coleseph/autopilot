/** Test-only application rows, apart from db.ts so that other seeds can use them without a cycle. */
import type pg from 'pg';

/**
 * Test-only: creates an application already in `state` (T-107). New rows may start only in an
 * initial state, so this inserts a queued row and then moves it the way applyTransition does
 * (flag + matching application_events row in one transaction), with event `test_seed`.
 */
/** Test-only snapshot with opaque answers, so an application may enter `submitted` (T-411). */
export async function insertTestSnapshot(
  db: { query: (text: string, values: unknown[]) => Promise<unknown> },
  userId: string,
  applicationId: string,
): Promise<void> {
  await db.query(
    "INSERT INTO application_snapshots (user_id, application_id, enc_answers, answers_digest, submitted_at, attempt) SELECT $1, $2, '\\x00', 'test', now(), 1 + count(*) FROM application_events WHERE application_id = $2 AND event = 'undo_observed_submit' ON CONFLICT DO NOTHING",
    [userId, applicationId],
  );
}

export async function seedApplication(
  pool: pg.Pool,
  row: {
    userId: string;
    state: string;
    profileId?: string;
    lane?: string;
    submittedAt?: Date;
  },
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO applications (user_id, profile_id, lane, ats, state) VALUES ($1, $2, $3, 'greenhouse', 'queued') RETURNING id",
      [row.userId, row.profileId ?? null, row.lane ?? null],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('seedApplication: insert returned no row');
    if (row.state === 'submitted') await insertTestSnapshot(client, row.userId, id);
    if (row.state !== 'queued') {
      await client.query("SELECT set_config('app.state_transition', $1, true)", [id]);
      await client.query('UPDATE applications SET state = $2, submitted_at = $3 WHERE id = $1', [
        id,
        row.state,
        row.submittedAt ?? null,
      ]);
      await client.query(
        "INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, 'queued', $3, 'test_seed', 'system')",
        [row.userId, id, row.state],
      );
    }
    await client.query('COMMIT');
    return id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Test-only terms flags for job rows (T-301: every job row must carry them). */
export const TEST_TERMS_FLAGS = {
  v: 1,
  source: 'test_source',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
} as const;
