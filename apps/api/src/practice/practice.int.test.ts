/** T-602 practice service on real Postgres (design sections 5, 8 and 11): the text flow, gates, limits and RLS. */
import type { AppError } from '@autopilot/contracts';
import { createDataAccess, upsertSchedule, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANSWERS_PER_DAY, createPracticeService } from './service';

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
    data = createDataAccess({
      connectionString: new URL(`/${tdb.name}`, DATABASE_URL).href,
      max: 4,
    });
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
      [b, ANSWERS_PER_DAY + 1],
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
});
