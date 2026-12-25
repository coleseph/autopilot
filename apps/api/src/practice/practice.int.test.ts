/** T-602 practice service on real Postgres (design sections 5, 8 and 11): the text flow, gates, limits and RLS. */
import { originIt } from '@autopilot/observability/testing';
import type { AppError } from '@autopilot/contracts';
import { upsertSchedule, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { ANSWERS_PER_DAY, createPracticeService } from './service';

const it = originIt(vitestIt);

const ANSWER =
  'Last year our checkout service kept timing out during sales events, so I was asked to fix it. ' +
  'I added a cache and moved the slow query into a background job, and response time dropped a lot.';

describe.skipIf(DATABASE_URL === undefined)('practice service (T-602)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  const common = [{ id: 'q1', text: 'Tell me about a time you led a project.' }];
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);
  const svc = () => createPracticeService({ common, now: () => new Date() });
  const code = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as AppError).code;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const id of [a, b])
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
    await q(`INSERT INTO prep_packs (user_id, questions) VALUES ($1, $2::jsonb)`, [
      a,
      JSON.stringify({
        v: 1,
        questions: [{ id: 'p1', text: 'Why this company?', origin: 'pack' }],
      }),
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('takes a typed answer once, queues one scoring message with ids only, and shows no score yet', async () => {
    const s = svc();
    const view = await data.withUserTx(a, (tx) =>
      s.create(tx, a, { questionKey: 'common:q1', mode: 'text' }),
    );
    expect(view).toMatchObject({ status: 'awaiting_answer', mode: 'text', score: null });
    expect(view.questionText).toBe(common[0]?.text);
    const answered = await data.withUserTx(a, (tx) => s.answer(tx, a, view.id, { text: ANSWER }));
    expect(answered.status).toBe('scoring');
    expect(await code(data.withUserTx(a, (tx) => s.answer(tx, a, view.id, { text: ANSWER })))).toBe(
      'conflict',
    );
    const out = await q(`SELECT topic, payload FROM outbox WHERE topic = 'workflow.practice'`);
    expect(out.rows).toHaveLength(1);
    const payload = (out.rows[0] as { payload: Record<string, unknown> }).payload;
    expect(
      Object.keys(payload)
        .filter((k) => k !== 'trace')
        .sort(),
    ).toEqual(['sessionId', 'userId']);
    expect(JSON.stringify(out.rows)).not.toContain('checkout');
  });

  it('resolves pack questions from the user’s own prep pack only', async () => {
    const s = svc();
    const mine = await data.withUserTx(a, (tx) =>
      s.create(tx, a, { questionKey: 'pack:p1', mode: 'text' }),
    );
    expect(mine.questionText).toBe('Why this company?');
    expect(
      await code(
        data.withUserTx(b, (tx) => s.create(tx, b, { questionKey: 'pack:p1', mode: 'text' })),
      ),
    ).toBe('not_found');
    expect(
      await code(
        data.withUserTx(a, (tx) => s.create(tx, a, { questionKey: 'common:nope', mode: 'text' })),
      ),
    ).toBe('not_found');
  });

  it('refuses a too-short answer, voice while it is unavailable, and another user’s session', async () => {
    const s = svc();
    const v = await data.withUserTx(a, (tx) =>
      s.create(tx, a, { questionKey: 'common:q1', mode: 'text' }),
    );
    expect(
      await code(data.withUserTx(a, (tx) => s.answer(tx, a, v.id, { text: 'Too short.' }))),
    ).toBe('invalid_request');
    expect(
      await code(
        data.withUserTx(a, (tx) => s.create(tx, a, { questionKey: 'common:q1', mode: 'voice' })),
      ),
    ).toBe('not_found');
    expect(await data.withUserTx(b, (tx) => s.owns(tx, b, v.id))).toBe(false);
    expect(await code(data.withUserTx(b, (tx) => s.get(tx, v.id)))).toBe('not_found');
  });

  it('limits answers to 30 a day', async () => {
    const s = svc();
    const v = await data.withUserTx(b, (tx) =>
      s.create(tx, b, { questionKey: 'common:q1', mode: 'text' }),
    );
    await q(
      `INSERT INTO practice_sessions (user_id, question_key, question_text, mode, status)
       SELECT $1, 'common:q1', 'x', 'text', 'done' FROM generate_series(1, $2)`,
      [b, ANSWERS_PER_DAY],
    );
    expect(await code(data.withUserTx(b, (tx) => s.answer(tx, b, v.id, { text: ANSWER })))).toBe(
      'rate_limited',
    );
  });

  it('queues due questions first, then pack questions, then the common pack', async () => {
    const s = svc();
    const sess = await data.withUserTx(a, (tx) =>
      s.create(tx, a, { questionKey: 'common:q1', mode: 'text' }),
    );
    await data.withUserTx(a, (tx) =>
      upsertSchedule(tx, a, {
        questionKey: 'common:q1',
        box: 1,
        dueAt: new Date(Date.now() - 3_600_000),
        lastScore: 40,
        sessionId: sess.id,
      }),
    );
    const items = await data.withUserTx(a, (tx) => s.queue(tx));
    expect(items.map((i) => [i.reason, i.questionKey])).toEqual([
      ['due', 'common:q1'],
      ['new_pack', 'pack:p1'],
    ]);
    expect(await data.withUserTx(b, (tx) => s.queue(tx))).toEqual([
      { questionKey: 'common:q1', questionText: common[0]?.text, reason: 'common', box: null },
    ]);
  });

  it('deletes a session', async () => {
    const s = svc();
    const v = await data.withUserTx(a, (tx) =>
      s.create(tx, a, { questionKey: 'common:q1', mode: 'text' }),
    );
    await data.withUserTx(a, (tx) => s.delete(tx, v.id));
    expect(await code(data.withUserTx(a, (tx) => s.get(tx, v.id)))).toBe('not_found');
  });

  describe('voice gates (AC 4, AC 5)', () => {
    const vsvc = (enabled = true) =>
      createPracticeService({ common, voiceEnabled: () => Promise.resolve(enabled) });
    const audioFile = async (user: string, scan = 'clean', purpose = 'audio') =>
      (
        await q(
          `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status)
           VALUES ($1, $2, $3, 'x', $4) RETURNING id`,
          [user, purpose, `users/${user}/audio/${randomUUID()}`, scan],
        )
      ).rows[0] as { id: string };
    const grant = (user: string, granted = true) =>
      data.withUserTx(user, (tx) => vsvc().setVoiceConsent(tx, user, granted));
    const mk = (user: string, svc = vsvc()) =>
      data.withUserTx(user, (tx) =>
        svc.create(tx, user, { questionKey: 'common:q1', mode: 'voice' }),
      );

    it('is unavailable when the flag is off, and needs consent when it is on', async () => {
      expect(await code(mk(a, vsvc(false)))).toBe('not_found');
      expect(await code(mk(a))).toBe('forbidden');
      await grant(a);
      expect(await mk(a)).toMatchObject({ mode: 'voice', status: 'awaiting_answer' });
      await grant(a, false);
      expect(await code(mk(a))).toBe('forbidden');
    });

    it('reports availability, consent and the seconds left on the plan', async () => {
      const st = await data.withUserTx(b, (tx) => vsvc().voiceStatus(tx, b));
      expect(st).toEqual({
        available: true,
        consented: false,
        secondsLeft: 1200,
        maxAnswerSeconds: 180,
      });
      const off = await data.withUserTx(b, (tx) => vsvc(false).voiceStatus(tx, b));
      expect(off.available).toBe(false);
      expect((await grant(b)).consented).toBe(true);
    });

    it('accepts a clean audio file of the user’s own and queues one scoring message', async () => {
      await grant(a);
      const view = await mk(a);
      const f = await audioFile(a);
      const answered = await data.withUserTx(a, (tx) =>
        vsvc().answer(tx, a, view.id, { fileId: f.id, durationMs: 45_000 }),
      );
      expect(answered.status).toBe('transcribing');
      const out = await q(`SELECT payload FROM outbox WHERE idempotency_key = $1`, [
        `practice:${view.id}`,
      ]);
      expect(out.rows).toHaveLength(1);
    });

    it('refuses another user’s file, a file still being scanned, and a non-audio file', async () => {
      await grant(a);
      const view = await mk(a);
      const answer = (fileId: string) =>
        data.withUserTx(a, (tx) => vsvc().answer(tx, a, view.id, { fileId, durationMs: 30_000 }));
      expect(await code(answer((await audioFile(b)).id))).toBe('not_found');
      expect(await code(answer((await audioFile(a, 'pending')).id))).toBe('not_found');
      expect(await code(answer((await audioFile(a, 'clean', 'resume')).id))).toBe('not_found');
      expect((await data.withUserTx(a, (tx) => vsvc().get(tx, view.id))).status).toBe(
        'awaiting_answer',
      );
    });

    it('stops a spoken answer that would pass the plan’s monthly minutes (429 voice_cap)', async () => {
      const c = randomUUID();
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        c,
        `wos_${c}`,
        `${c}@example.test`,
      ]);
      await grant(c);
      await q(
        `INSERT INTO usage_ledger (user_id, meter, quantity, period, source_id, meter_state)
         VALUES ($1, 'voice_seconds', 1150, $2, $3, 'local')`,
        [c, new Date().toISOString().slice(0, 7), randomUUID()],
      );
      const view = await mk(c);
      const f = await audioFile(c);
      const err = (await data
        .withUserTx(c, (tx) => vsvc().answer(tx, c, view.id, { fileId: f.id, durationMs: 60_000 }))
        .catch((e: unknown) => e)) as AppError;
      expect(err.code).toBe('rate_limited');
      expect(err.details?.[0]?.code).toBe('voice_cap');
      const ok = await data.withUserTx(c, (tx) =>
        vsvc().answer(tx, c, view.id, { fileId: f.id, durationMs: 45_000 }),
      );
      expect(ok.status).toBe('transcribing');
    });
  });
});
