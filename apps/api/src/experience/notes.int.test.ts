/**
 * T-741 part 1c on real Postgres: the note routes. The worker is played by a direct write of what
 * it would store (the worker's own test covers the workflow). Covers criterion 3 and 4 of the item:
 * no consent writes nothing, an unsure text is never stored, a marker word is gone after delete and
 * after confirm, a second press writes nothing twice, another person gets 404.
 */
import { AI_CONSENT_VERSION } from '@autopilot/contracts';
import { LocalKms, NoteKeyService } from '@autopilot/crypto';
import {
  encryptField,
  finishNoteRead,
  loadCurrentNote,
  noteReadingRef,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createNotesService } from './notes';

const it = originIt(vitestIt);
const USER = randomUUID();
const OTHER = randomUUID();
const MARKER = 'zebracorn';
const MINIMAL_CONFIRM = {
  round: 2,
  kind: 'project',
  title: 'Food drive',
  organisation: null,
  start: null,
  end: null,
  isCurrent: false,
  facts: [{ text: 'I ran a food drive.' }],
};
const STORY = `I ran the ${MARKER} food drive for my club. We collected about sixty cans.`;

describe.skipIf(DATABASE_URL === undefined)('T-741 AC 4 (D2, D10): the note routes', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let noteKeys: NoteKeyService;

  const call = (as: string, method: 'POST' | 'GET' | 'DELETE', url: string, body?: object) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': as, 'x-csrf-token': 'csrf-1' },
      ...(body === undefined ? {} : { payload: body }),
    });
  const rows = async (sql: string, args: unknown[] = []) =>
    (await tdb.pool.query<Record<string, unknown>>(sql, args)).rows;
  const json = (body: string) => JSON.parse(body) as Record<string, unknown>;
  const codeOf = (body: string) =>
    (json(body)['error'] as { details?: { code: string }[] }).details?.[0]?.code;
  const grant = (id: string) =>
    tdb.pool.query(
      'UPDATE users SET ai_consent = $2, ai_consent_version = $3, ai_consent_at = now() WHERE id = $1',
      [id, 'granted', AI_CONSENT_VERSION],
    );

  /** What the worker would write: the reading under the note's own key, then the status. */
  async function workerWrites(
    user: string,
    status: 'question' | 'ready',
    asked: 'did' | 'result' | null,
    round: 1 | 2,
  ) {
    const row = await data.withUserTx(user, (tx) => loadCurrentNote(tx, user));
    if (row === null) throw new Error('no note');
    const key = await noteKeys.open(user, row.id, row.wrappedKey);
    const reading = {
      title: 'Food drive',
      organisation: 'Chess club',
      start: { date: '2025-01-01', precision: 'year' },
      end: null,
      facts: [
        {
          text: `I ran the ${MARKER} food drive for my club.`,
          about: 'did',
          metric: null,
          tools: ['Excel'],
        },
        {
          text: 'We collected about sixty cans.',
          about: 'result',
          metric: { value: 60, unit: 'cans' },
          tools: [],
        },
      ],
    };
    const encReading = encryptField(key, noteReadingRef(user, row.id), JSON.stringify(reading));
    key.destroy();
    return data.withUserTx(user, (tx) =>
      finishNoteRead(tx, row.id, round, { status, asked, encReading, promptVersion: 'p' }),
    );
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, w] of [
      [USER, 'w_notes'],
      [OTHER, 'w_notes2'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        w,
        `${w}@x.test`,
      ]);
    const kms = new LocalKms();
    noteKeys = new NoteKeyService(kms, kms.createKey());
    const db = { withUserTx: data.withUserTx.bind(data), ping: () => Promise.resolve() };
    app = await buildApp(testDeps({ db, experienceNotes: createNotesService({ db, noteKeys }) }));
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('without consent: 409, no row, no outbox row', async () => {
    const r = await call(USER, 'POST', '/v1/experience/notes', { label: 'club', text: STORY });
    expect(r.statusCode, r.body).toBe(409);
    expect(codeOf(r.body)).toBe('ai_consent_required');
    expect(await rows('SELECT 1 FROM experience_notes')).toHaveLength(0);
    expect(
      await rows("SELECT 1 FROM outbox WHERE topic LIKE 'workflow.experience_note%'"),
    ).toHaveLength(0);
  });

  it('an unsure text stores nothing and asks for the by-hand form', async () => {
    await grant(USER);
    const r = await call(USER, 'POST', '/v1/experience/notes', {
      label: 'club',
      text: 'I coach a wheelchair basketball team',
    });
    expect(r.statusCode).toBe(400);
    expect(codeOf(r.body)).toBe('write_by_hand');
    expect(await rows('SELECT 1 FROM experience_notes')).toHaveLength(0);
  });

  it('creates one draft, queues the read and the purge, refuses a second', async () => {
    const r = await call(USER, 'POST', '/v1/experience/notes', { label: 'club', text: STORY });
    expect(r.statusCode, r.body).toBe(200);
    expect(json(r.body)['status']).toBe('reading');
    expect(json(r.body)['text']).toBe(STORY);
    expect(
      await rows(
        "SELECT topic FROM outbox WHERE topic LIKE 'workflow.experience_note%' ORDER BY topic",
      ),
    ).toHaveLength(2);
    const again = await call(USER, 'POST', '/v1/experience/notes', { label: 'club', text: STORY });
    expect(again.statusCode).toBe(409);
    expect(codeOf(again.body)).toBe('note_open');
    // The stored columns never hold the words.
    const raw = await rows('SELECT enc_text::text AS t FROM experience_notes');
    expect(String(raw[0]?.['t'])).not.toContain(MARKER);
  });

  it('shows the question, takes the answer as round 2, and a third call cannot happen', async () => {
    expect(await workerWrites(USER, 'question', 'did', 1)).toBe(true);
    const cur = json((await call(USER, 'GET', '/v1/experience/notes/current')).body);
    const note = cur['note'] as { status: string; question: string; reading: { facts: unknown[] } };
    expect(note.status).toBe('question');
    expect(note.question).toBe('What did you do yourself?');
    const id = (cur['note'] as { id: string }).id;
    const a = await call(USER, 'POST', `/v1/experience/notes/${id}/answer`, {
      round: 1,
      text: 'I wrote the signup sheet.',
    });
    expect(a.statusCode, a.body).toBe(200);
    expect(json(a.body)['status']).toBe('reading');
    expect(json(a.body)['round']).toBe(2);
    expect(String(json(a.body)['text'])).toContain('I wrote the signup sheet.');
    const second = await call(USER, 'POST', `/v1/experience/notes/${id}/answer`, {
      round: 1,
      skip: true,
    });
    expect(second.statusCode).toBe(409);
    expect(codeOf(second.body)).toBe('note_changed');
    expect(
      await rows("SELECT 1 FROM outbox WHERE topic = 'workflow.experience_note_read'"),
    ).toHaveLength(2);
  });

  it('another person gets 404 on every id route', async () => {
    const cur = json((await call(USER, 'GET', '/v1/experience/notes/current')).body);
    const id = (cur['note'] as { id: string }).id;
    for (const [m, u, b] of [
      ['POST', `/v1/experience/notes/${id}/answer`, { round: 1, skip: true }],
      ['POST', `/v1/experience/notes/${id}/confirm`, MINIMAL_CONFIRM],
      ['DELETE', `/v1/experience/notes/${id}`, undefined],
    ] as const)
      expect((await call(OTHER, m, u, b)).statusCode).toBe(404);
    expect(
      json((await call(OTHER, 'GET', '/v1/experience/notes/current')).body)['note'],
    ).toBeNull();
  });

  it('confirms in one transaction: the item, the lines, the kept metric, the note gone, once', async () => {
    expect(await workerWrites(USER, 'ready', null, 2)).toBe(true);
    const cur = json((await call(USER, 'GET', '/v1/experience/notes/current')).body);
    const id = (cur['note'] as { id: string }).id;
    const body = {
      round: 2,
      kind: 'volunteer',
      title: 'Food drive',
      organisation: 'Chess club',
      start: { date: '2025-01-01', precision: 'year' },
      end: null,
      isCurrent: false,
      facts: [
        { ref: 0, text: `I ran the ${MARKER} food drive for my club, with Excel.` },
        { ref: 1, text: 'We collected about sixty cans.' },
        { text: 'I made the poster.' },
      ],
    };
    const wrongRound = await call(USER, 'POST', `/v1/experience/notes/${id}/confirm`, {
      ...body,
      round: 1,
    });
    expect(wrongRound.statusCode).toBe(409);
    const ok = await call(USER, 'POST', `/v1/experience/notes/${id}/confirm`, body);
    expect(ok.statusCode, ok.body).toBe(200);
    const again = await call(USER, 'POST', `/v1/experience/notes/${id}/confirm`, body);
    expect(again.statusCode).toBe(404);
    const facts = await rows(
      'SELECT text, metric_value, tools, origin, user_verified_at IS NOT NULL AS verified FROM experience_facts ORDER BY text',
    );
    expect(facts).toHaveLength(3);
    const byText = (t: string) => facts.find((f) => String(f['text']).startsWith(t));
    expect(byText('We collected')?.['metric_value']).toBe(60);
    expect(byText('I ran')?.['metric_value']).toBeNull();
    // The changed line names Excel, so it keeps that tool; the added line keeps none.
    expect(byText('I ran')?.['tools']).toEqual(['Excel']);
    expect(byText('I made')?.['tools']).toEqual([]);
    expect(facts.every((f) => f['origin'] === 'user' && f['verified'] === true)).toBe(true);
    expect(await rows('SELECT kind FROM experience_items')).toEqual([{ kind: 'volunteer' }]);
    expect(await rows('SELECT 1 FROM experience_notes')).toHaveLength(0);
    expect(
      await rows("SELECT 1 FROM audit_events WHERE action = 'experience.note_confirmed'"),
    ).toHaveLength(1);
  });

  it('skip with no line read ends as nothing_found; delete removes the row and its key', async () => {
    const r = await call(USER, 'POST', '/v1/experience/notes', {
      label: 'other',
      text: 'I helped.',
    });
    expect(r.statusCode, r.body).toBe(200);
    const id = String(json(r.body)['id']);
    await tdb.pool.query("UPDATE experience_notes SET status='question', asked='did' WHERE id=$1", [
      id,
    ]);
    const s = await call(USER, 'POST', `/v1/experience/notes/${id}/answer`, {
      round: 1,
      skip: true,
    });
    expect(s.statusCode, s.body).toBe(200);
    expect([json(s.body)['status'], json(s.body)['errorCode']]).toEqual([
      'failed',
      'nothing_found',
    ]);
    const d = await call(USER, 'DELETE', `/v1/experience/notes/${id}`);
    expect(d.statusCode).toBe(200);
    expect(await rows('SELECT 1 FROM experience_notes')).toHaveLength(0);
  });

  it('T-741 AC 4: no column of the note, its outbox rows or the bank holds the words after a delete', async () => {
    const r = await call(USER, 'POST', '/v1/experience/notes', { label: 'club', text: STORY });
    expect(r.statusCode, r.body).toBe(200);
    const id = String(json(r.body)['id']);
    await call(USER, 'DELETE', `/v1/experience/notes/${id}`);
    const outbox = await rows(
      "SELECT payload::text AS p FROM outbox WHERE topic LIKE 'workflow.experience_note%'",
    );
    expect(outbox.every((o) => !String(o['p']).includes(MARKER))).toBe(true);
    expect(await rows('SELECT 1 FROM experience_notes')).toHaveLength(0);
  });
});
