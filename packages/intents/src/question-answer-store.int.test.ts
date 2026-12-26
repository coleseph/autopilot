/** T-956 AC 4 and build conditions 2 and 7 against real Postgres: ask once, reuse, never risky. */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  confirmedMappings,
  confirmMapping,
  keyOf,
  savedAnswerFor,
  saveQuestionAnswer,
  type AskedField,
} from './question-answer-store.js';

describe.skipIf(DATABASE_URL === undefined)('T-956 AC 4: ask once', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let acme: string;
  let globex: string;
  const now = new Date('2026-12-26T12:00:00Z');

  const one = async (sql: string, values: unknown[] = []): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(sql, values);
    const row = r.rows[0];
    if (row === undefined) throw new Error('no row');
    return row.id;
  };
  const rawRows = async () =>
    (
      await tdb.pool.query<{ user_id: string; question_key: string; value: string }>(
        'SELECT user_id, question_key, value FROM question_answers',
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of [a, b].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(i)}-${id}`,
        `u${String(i)}-${id}@example.test`,
      ]);
    }
    acme = await one("INSERT INTO companies (name) VALUES ('Acme') RETURNING id");
    globex = await one("INSERT INTO companies (name) VALUES ('Globex') RETURNING id");
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  const save = (
    userId: string,
    field: AskedField,
    value: string,
    companyId: string,
    reuseEverywhere = false,
  ) =>
    app.withUserTx(userId, (tx) =>
      saveQuestionAnswer(tx, {
        userId,
        field,
        intentKey: null,
        value,
        companyId,
        reuseEverywhere,
        now,
      }),
    );

  it('an answer given on a Greenhouse field is used for the same Lever field without asking', async () => {
    const team = {
      family: 'single',
      label: 'Which team interests you most? *',
      options: ['Platform', 'Data'],
    } as const;
    expect(await save(a, { ...team, ats: 'greenhouse' }, 'Platform', acme)).toEqual({
      kind: 'save',
    });
    // The worker fills the Lever form at another employer: a closed control is used everywhere.
    const lever = { ...team, label: 'Which team interests you most?', ats: 'lever' } as const;
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, lever, globex))).toBe('Platform');
    // Another user sees nothing (RLS).
    expect(await worker.withUserTx(b, (tx) => savedAnswerFor(tx, lever, globex))).toBeNull();
  });

  it('a different country is a different question', async () => {
    const office = (where: string): AskedField => ({
      family: 'boolean',
      label: `Can you commute to our office in ${where}?`,
      options: [],
    });
    await save(a, office('Toronto'), 'true', acme);
    expect(keyOf(office('Toronto'))).not.toBe(keyOf(office('Austin')));
    expect(
      await worker.withUserTx(a, (tx) => savedAnswerFor(tx, office('Austin'), acme)),
    ).toBeNull();
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, office('Toronto'), globex))).toBe(
      'true',
    );
  });

  it('a long text is used again only at the same employer, unless the person opts in (condition 7)', async () => {
    const why: AskedField = {
      family: 'long_text',
      label: 'What draws you to this mission?',
      options: [],
    };
    await save(a, why, 'Acme builds tools I use every day.', acme);
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, why, acme))).toBe(
      'Acme builds tools I use every day.',
    );
    // The same long-text question at a second employer is asked again.
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, why, globex))).toBeNull();
    const story: AskedField = {
      family: 'long_text',
      label: 'Tell us about a hard bug you fixed',
      options: [],
    };
    await save(a, story, 'A race in a queue consumer.', acme, true);
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, story, globex))).toBe(
      'A race in a queue consumer.',
    );
  });

  it('never writes a risky or S3-looking question, and asks it every time', async () => {
    const before = (await rawRows()).length;
    const risky: AskedField[] = [
      { family: 'single', label: 'What is your gender identity?', options: ['A', 'B'] },
      { family: 'text', label: 'Have you ever been convicted of a felony?', options: [] },
      { family: 'boolean', label: 'Are you legally authorized to work in Canada?', options: [] },
      { family: 'text', label: 'Expected base salary', options: [] },
    ];
    for (const f of risky) {
      expect(await save(a, f, 'anything', acme)).toEqual({
        kind: 'refuse',
        reason: 'risky_question',
      });
      expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, f, acme))).toBeNull();
    }
    expect((await rawRows()).length).toBe(before);
  });

  it('a certification checkbox no attestation phrase matches is never saved or filled again', async () => {
    const f: AskedField = {
      family: 'boolean',
      label: 'I confirm everything above is accurate',
      options: [],
    };
    expect(await save(a, f, 'true', acme)).toEqual({ kind: 'refuse', reason: 'risky_question' });
    await tdb.pool.query(
      `INSERT INTO question_answers (user_id, question_key, family, value, company_id, confirmed_at)
       VALUES ($1, $2, 'boolean', 'true', $3, now())`,
      [a, keyOf(f), acme],
    );
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, f, acme))).toBeNull();
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, f, globex))).toBeNull();
    await tdb.pool.query('DELETE FROM question_answers WHERE question_key = $1', [keyOf(f)]);
  });

  it('a row saved before a rule tightened is never used for a risky question', async () => {
    const f: AskedField = { family: 'text', label: 'What is your date of birth?', options: [] };
    await tdb.pool.query(
      `INSERT INTO question_answers (user_id, question_key, family, value, company_id, confirmed_at)
       VALUES ($1, $2, 'text', '1990-01-01', $3, now())`,
      [a, keyOf(f), acme],
    );
    expect(await worker.withUserTx(a, (tx) => savedAnswerFor(tx, f, acme))).toBeNull();
    await tdb.pool.query('DELETE FROM question_answers WHERE question_key = $1', [keyOf(f)]);
  });

  it('the worker reads but cannot write answers', async () => {
    const f: AskedField = { family: 'text', label: 'Preferred team name', options: [] };
    await expect(
      worker.withUserTx(a, (tx) =>
        saveQuestionAnswer(tx, {
          userId: a,
          field: f,
          intentKey: null,
          value: 'x',
          companyId: acme,
          reuseEverywhere: false,
          now,
        }),
      ),
    ).rejects.toHaveProperty(
      'cause.message',
      expect.stringMatching(/permission denied/) as unknown,
    );
  });

  it('a user cannot write a row for another user', async () => {
    const f: AskedField = { family: 'text', label: 'Favourite editor', options: [] };
    await expect(
      app.withUserTx(b, (tx) =>
        saveQuestionAnswer(tx, {
          userId: a,
          field: f,
          intentKey: null,
          value: 'vim',
          companyId: acme,
          reuseEverywhere: false,
          now,
        }),
      ),
    ).rejects.toHaveProperty(
      'cause.message',
      expect.stringMatching(/row-level security/) as unknown,
    );
  });

  it('the database refuses a key whose family is not the row family, and an empty value', async () => {
    await expect(
      tdb.pool.query(
        `INSERT INTO question_answers (user_id, question_key, family, value, company_id, confirmed_at)
         VALUES ($1, 'q1:text:team:-', 'long_text', 'x', $2, now())`,
        [a, acme],
      ),
    ).rejects.toThrow(/question_answers_family_key_ck/);
    await expect(
      tdb.pool.query(
        `INSERT INTO question_answers (user_id, question_key, family, value, company_id, confirmed_at)
         VALUES ($1, 'q1:text:team2:-', 'text', '  ', $2, now())`,
        [a, acme],
      ),
    ).rejects.toThrow(/question_answers_value_ck/);
  });

  it('a confirmed mapping is kept per user and question key; unknown intents are refused', async () => {
    const f: AskedField = {
      family: 'single',
      label: 'Will you relocate for this job?',
      options: ['Yes', 'No'],
    };
    expect(
      await app.withUserTx(a, (tx) => confirmMapping(tx, a, f, 'relocation_willingness', now)),
    ).toBe(true);
    expect(await app.withUserTx(a, (tx) => confirmMapping(tx, a, f, 'not_an_intent', now))).toBe(
      false,
    );
    const mine = await worker.withUserTx(a, (tx) => confirmedMappings(tx, [f]));
    expect([...mine.entries()]).toEqual([[keyOf(f), 'relocation_willingness']]);
    const theirs = await worker.withUserTx(b, (tx) => confirmedMappings(tx, [f]));
    expect(theirs.size).toBe(0);
  });
});
