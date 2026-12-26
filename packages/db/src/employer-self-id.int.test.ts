/**
 * T-968 self-ID counts (D7 and the review conditions on #779), real Postgres, connected as the
 * deployed employer login shape (__tests__/employer-jobs-world.ts): cells below 10 are hidden, with
 * complementary suppression; one breakdown per question and no total; a snapshot at most weekly and
 * only after 10 new answers; every read audited.
 */
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { DATABASE_URL } from './__tests__/db.js';
import { a3, useJobsWorld } from './__tests__/employer-jobs-world.js';
import { ids, rows, TRACE } from './__tests__/employer-world.js';
import { withEmployerTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-968 self-ID counts', () => {
  const world = useJobsWorld();
  let admin: pg.Pool;
  let db: Database;
  let jobA: string;
  let jobB: string;
  beforeEach(() => {
    ({ admin, db, jobA, jobB } = world);
  });

  describe('T-968 self-ID counts (review conditions on #779)', () => {
    const Q = 'us-2026-1';
    const tally = async (job: string, question: string, cells: Record<string, number>) => {
      for (const [code, n] of Object.entries(cells))
        await admin.query(
          `INSERT INTO employer_self_id_tallies (job_id, block_version, question, answer_code, answers)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (job_id, block_version, question, answer_code) DO UPDATE SET answers = $5`,
          [job, Q, question, code, n],
        );
    };
    const counts = (job = jobA, user = ids.a1) =>
      withEmployerTx(db, { employerUserId: user, orgId: ids.orgA }, (tx) =>
        rows<{ block_version: string; question: string; answer_code: string; answers: number }>(
          tx,
          sql`SELECT block_version, question, answer_code, answers FROM employer_self_id_counts(${job}::uuid, ${TRACE})`,
        ),
      );
    const backdate = (days: number) =>
      admin.query(
        `UPDATE employer_self_id_snapshots SET taken_at = taken_at - make_interval(days => $1)`,
        [days],
      );

    it('T-968 self-ID: fewer than 10 answers show nothing', async () => {
      await tally(jobA, 'gender', { woman: 5, man: 4 });
      expect(await counts()).toEqual([]);
    });

    it('T-968 self-ID: one breakdown per question, never crossed, and no total', async () => {
      const cols = await admin.query<{ c: string }>(
        `SELECT unnest(proargnames[3:]) AS c FROM pg_proc WHERE proname = 'employer_self_id_counts'`,
      );
      expect(cols.rows.map((r) => r.c)).toEqual([
        'block_version',
        'question',
        'answer_code',
        'answers',
        'as_of',
      ]);
      await tally(jobA, 'gender', { woman: 30, man: 25 });
      await tally(jobA, 'veteran', { not_veteran: 50, decline: 5 });
      const got = await counts();
      expect(got.map((r) => `${r.question}:${r.answer_code}:${String(r.answers)}`)).toEqual([
        'gender:man:25',
        'gender:woman:30',
      ]);
    });

    it('T-968 self-ID: a hidden cell cannot be worked out by subtraction (complementary suppression)', async () => {
      // One small cell alone would be the total minus the rest; so a second cell is hidden with it.
      const cases: Record<string, number>[] = [
        { a: 40, b: 25, c: 4 },
        { a: 30, b: 9, c: 1 },
        { a: 12, b: 3 },
        { a: 5 },
        { a: 11, b: 12, c: 13 },
        { a: 100, b: 1, c: 1, d: 1 },
        { a: 20, b: 10, c: 9, d: 10 },
      ];
      for (let i = 0; i < 40; i += 1) {
        const cell: Record<string, number> = {};
        for (const code of ['a', 'b', 'c', 'd', 'e'])
          cell[code] = (i * 7 + code.charCodeAt(0) * 13) % 37;
        cases.push(cell);
      }
      for (const cells of cases) {
        await admin.query('DELETE FROM employer_self_id_snapshots');
        await admin.query('DELETE FROM employer_self_id_tallies');
        await tally(jobA, 'race', cells);
        const total = Object.values(cells).reduce((s, n) => s + n, 0);
        const shown = await counts();
        const present = Object.entries(cells).filter(([, n]) => n > 0);
        if (Math.max(...present.map(([, n]) => n), 0) < 10) {
          expect(shown, JSON.stringify(cells)).toEqual([]);
          continue;
        }
        const visible = new Map(shown.map((r) => [r.answer_code, r.answers]));
        for (const [code, n] of visible) {
          expect(n, JSON.stringify(cells)).toBeGreaterThanOrEqual(10);
          expect(cells[code]).toBe(n);
        }
        const hidden = present.filter(([code]) => !visible.has(code));
        const hiddenSum = hidden.reduce((s, [, n]) => s + n, 0);
        if (hidden.length > 0) {
          expect(hidden.length, JSON.stringify(cells)).toBeGreaterThanOrEqual(2);
          expect(hiddenSum, JSON.stringify(cells)).toBeGreaterThanOrEqual(10);
        }
        expect(total - [...visible.values()].reduce((s, n) => s + n, 0)).toBe(hiddenSum);
      }
    });

    it('T-968 self-ID: at most one snapshot a week, and only after 10 new answers; one new application changes nothing', async () => {
      await tally(jobA, 'gender', { woman: 30, man: 25 });
      const first = await counts();
      expect(first.length).toBe(2);
      // One more application: nothing shown changes.
      await tally(jobA, 'gender', { woman: 31 });
      expect(await counts()).toEqual(first);
      // Ten more within the week: still nothing.
      await tally(jobA, 'gender', { woman: 41 });
      expect(await counts()).toEqual(first);
      // A week on, with only 9 new answers since the snapshot (55 -> 64): still nothing.
      await tally(jobA, 'gender', { woman: 39 });
      await backdate(8);
      expect(await counts()).toEqual(first);
      // A week on with 10 new answers: a new snapshot.
      await tally(jobA, 'gender', { woman: 40 });
      expect(await counts()).toEqual([
        { block_version: Q, question: 'gender', answer_code: 'man', answers: 25 },
        { block_version: Q, question: 'gender', answer_code: 'woman', answers: 40 },
      ]);
      const snaps = await admin.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM employer_self_id_snapshots WHERE job_id = $1',
        [jobA],
      );
      expect(snaps.rows[0]?.n).toBe(2);
    });

    it('T-968 self-ID: every read is audited, a viewer may read, and another organisation’s job is refused', async () => {
      await tally(jobA, 'gender', { woman: 30, man: 25 });
      expect((await counts(jobA, a3)).length).toBe(2);
      await expect(counts(jobB)).rejects.toMatchObject({ cause: { code: 'P0002' } });
      const audit = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM employer_audit_events
          WHERE action = 'self_id.read' AND subject_id = $1 AND created_at >= $2`,
        [jobA, world.mark],
      );
      expect(audit.rows[0]?.n).toBe(1);
    });
  });
});
