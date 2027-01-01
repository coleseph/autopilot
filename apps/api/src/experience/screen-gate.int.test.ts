/**
 * T-741 D11 on real Postgres: the screen stands before every write of an entry or a fact, a "yes"
 * saves an unsure text with a mark that only that exact text fits, a cut is never saved, and what
 * goes to a model is screened again (rows from before the gate have no mark).
 */
import { aboutWorkMark } from '@autopilot/core';
import { loadSeekerFacts, loadTailoringInputs, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createExperienceService } from './service';

const it = originIt(vitestIt);
const USER = randomUUID();
const QUESTION = 'Is this about your work, and not about your own health, religion or background?';

describe.skipIf(DATABASE_URL === undefined)('T-741 D11 the screen on every saved line', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let job = '';

  const call = (method: 'POST' | 'PATCH', url: string, body: object) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': USER, 'x-csrf-token': 'csrf-1' },
      payload: body,
    });
  const rows = async (sql: string, args: unknown[] = []) =>
    (await tdb.pool.query<Record<string, unknown>>(sql, args)).rows;
  const errorOf = (body: string) =>
    JSON.parse(body) as { error: { code: string; message: string; details?: { code: string }[] } };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      USER,
      'w_gate',
      'gate@x.test',
    ]);
    job =
      (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Engineer', $1::jsonb, 'g1') RETURNING id",
          [JSON.stringify(TEST_TERMS_FLAGS)],
        )
      ).rows[0]?.id ?? '';
    const db = { withUserTx: data.withUserTx.bind(data), ping: () => Promise.resolve() };
    app = await buildApp(
      testDeps({
        db,
        experience: createExperienceService({ db, importKeys: undefined as never }),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    sid: 'sid-gate',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('saves a clean fact with no mark', async () => {
    const r = await call('POST', '/v1/experience/facts', {
      itemId: null,
      text: 'Ran the Friday table for the chess club.',
    });
    expect(r.statusCode, r.body).toBe(200);
    const [row] = await rows(
      "SELECT about_work_hash FROM experience_facts WHERE text LIKE 'Ran the Friday%'",
    );
    expect(row?.['about_work_hash']).toBeNull();
  });

  it('asks one fixed question for an unsure text, saves nothing, and a yes saves it with a mark', async () => {
    const body = { itemId: null, text: 'I coach a wheelchair basketball team' };
    const asked = await call('POST', '/v1/experience/facts', body);
    expect(asked.statusCode).toBe(400);
    expect(errorOf(asked.body).error.message).toBe(QUESTION);
    expect(errorOf(asked.body).error.details).toEqual([{ path: 'text', code: 'screen_unsure' }]);
    expect(await rows("SELECT 1 FROM experience_facts WHERE text LIKE 'I coach%'")).toHaveLength(0);

    const yes = await call('POST', '/v1/experience/facts', { ...body, aboutWork: true });
    expect(yes.statusCode, yes.body).toBe(200);
    const [row] = await rows(
      "SELECT about_work_hash FROM experience_facts WHERE text LIKE 'I coach%'",
    );
    expect(row?.['about_work_hash']).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('never saves a cut text, even after a yes, and offers the text without the cut part', async () => {
    const text = "I use a wheelchair and still built the school's accessibility map app.";
    for (const aboutWork of [undefined, true]) {
      const r = await call('POST', '/v1/experience/facts', { itemId: null, text, aboutWork });
      expect(r.statusCode).toBe(400);
      expect(errorOf(r.body).error.details).toEqual([{ path: 'text', code: 'screen_cut' }]);
    }
    expect(
      await rows("SELECT 1 FROM experience_facts WHERE text LIKE '%wheelchair and%'"),
    ).toHaveLength(0);
    const offer = await call('POST', '/v1/experience/screen', { text });
    expect(offer.json()).toEqual({
      result: 'cut',
      text: expect.not.stringMatching(/wheelchair/iu) as string,
    });
    expect(offer.json<{ text: string }>().text).toContain('accessibility map app');
  });

  it('an edit clears the mark, and edited unsure text asks again', async () => {
    const [f] = await rows("SELECT id FROM experience_facts WHERE text LIKE 'I coach%'");
    const id = f?.['id'] as string;
    const clean = await call('PATCH', `/v1/experience/facts/${id}`, {
      text: 'Coached the school basketball team.',
    });
    expect(clean.statusCode, clean.body).toBe(200);
    expect(
      (await rows('SELECT about_work_hash FROM experience_facts WHERE id = $1', [id]))[0]?.[
        'about_work_hash'
      ],
    ).toBeNull();
    const again = await call('PATCH', `/v1/experience/facts/${id}`, { text: 'a veterans charity' });
    expect(again.statusCode).toBe(400);
    expect(errorOf(again.body).error.details).toEqual([{ path: 'text', code: 'screen_unsure' }]);
  });

  it('screens an entry’s title and organisation together', async () => {
    const asked = await call('POST', '/v1/experience/items', {
      title: 'Volunteer',
      employer: 'a veterans charity',
    });
    expect(asked.statusCode).toBe(400);
    expect(errorOf(asked.body).error.details).toEqual([{ path: 'title', code: 'screen_unsure' }]);
    const yes = await call('POST', '/v1/experience/items', {
      title: 'Volunteer',
      employer: 'a veterans charity',
      aboutWork: true,
    });
    expect(yes.statusCode, yes.body).toBe(200);
    const id = yes.json<{ id: string }>().id;
    expect(
      (await rows('SELECT about_work_hash FROM experience_items WHERE id = $1', [id]))[0]?.[
        'about_work_hash'
      ],
    ).toMatch(/^[0-9a-f]{64}$/u);
    const moved = await call('PATCH', `/v1/experience/items/${id}`, { employer: 'Public library' });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(
      (await rows('SELECT about_work_hash FROM experience_items WHERE id = $1', [id]))[0]?.[
        'about_work_hash'
      ],
    ).toBeNull();
  });

  it('what goes to a model is screened again: an old unscreened row and an edited marked row stay out', async () => {
    const item = (
      await rows(
        "INSERT INTO experience_items (user_id, title, kind) VALUES ($1, 'Volunteer', 'volunteer') RETURNING id",
        [USER],
      )
    )[0]?.['id'] as string;
    const fact = (text: string, mark: string | null) =>
      tdb.pool.query(
        `INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at, about_work_hash)
         VALUES ($1, $2, $3, now(), $4)`,
        [USER, item, text, mark],
      );
    await fact('Ran the sorting table at the food bank.', null);
    await fact('adults with autism', null); // from before the gate
    await fact('a veterans charity', aboutWorkMark(['a veterans charity']));
    await fact('a veterans charity twice a week', aboutWorkMark(['a veterans charity']));
    const inputs = await data.withUserTx(USER, (tx) => loadTailoringInputs(tx, USER, job));
    const texts = inputs?.facts.map((f) => f.text) ?? [];
    expect(texts).toContain('Ran the sorting table at the food bank.');
    expect(texts).not.toContain('adults with autism');
    expect(texts).toContain('a veterans charity'); // the mark fits this exact text
    expect(texts).not.toContain('a veterans charity twice a week'); // an edit left the mark behind
  });

  it('refuses a by-hand fact whose tool the screen does not call clean', async () => {
    const bad = await call('POST', '/v1/experience/facts', {
      itemId: null,
      text: 'Ran the sorting table at the food bank.',
      tools: ['Excel', 'a veterans charity'],
    });
    expect(bad.statusCode).toBe(400);
    expect(errorOf(bad.body).error.details).toEqual([{ path: 'tools', code: 'screen_cut' }]);
    const ok = await call('POST', '/v1/experience/facts', {
      itemId: null,
      text: 'Tracked the stock count in a sheet.',
      tools: ['Excel'],
    });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('a tool from before the gate reaches neither the tailoring inputs nor the seeker facts', async () => {
    const item = (
      await rows(
        "INSERT INTO experience_items (user_id, title, kind) VALUES ($1, 'Tools job', 'volunteer') RETURNING id",
        [USER],
      )
    )[0]?.['id'] as string;
    await tdb.pool.query(
      `INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at, tools)
       VALUES ($1, $2, 'Kept the shelves stocked.', now(), ARRAY['Excel','adults with autism'])`,
      [USER, item],
    );
    const profile = (
      await rows("INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id", [USER])
    )[0]?.['id'] as string;
    const inputs = await data.withUserTx(USER, (tx) => loadTailoringInputs(tx, USER, job));
    const tools = inputs?.facts.flatMap((f) => f.tools) ?? [];
    expect(tools).toContain('Excel');
    expect(tools).not.toContain('adults with autism');
    const seeker = await data.withUserTx(USER, (tx) =>
      loadSeekerFacts(tx, USER, profile, new Date()),
    );
    expect(seeker?.facts.skills).toContain('Excel');
    expect(seeker?.facts.skills).not.toContain('adults with autism');
  });
});
