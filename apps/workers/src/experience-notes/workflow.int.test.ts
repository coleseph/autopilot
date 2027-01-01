/**
 * T-741 note workflows (real Postgres 16 + DBOS, in-process): the model sees only the words (never the
 * label), what it proposes is checked in code before it is stored, a note that was deleted or
 * answered meanwhile is never written to, a missing consent deletes the note, every end sets a
 * status, DBOS's own tables never hold the words (TM-DB-06), and the purge deletes only what is past
 * its 24 hours.
 */
import { randomUUID } from 'node:crypto';
import { LocalKms, NoteKeyService } from '@autopilot/crypto';
import {
  decryptField,
  encryptField,
  insertNote,
  noteReadingRef,
  noteTextRef,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  createGateway,
  createMemoryLedger,
  type ConsentPort,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { allowAllConsent, denyAllConsent } from '@autopilot/llm-gateway/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { registerExperienceNotePurge, registerExperienceNoteRead } from './workflow.js';

const KMS = new LocalKms();
const KEYS = new NoteKeyService(KMS, KMS.deriveKey(Buffer.alloc(32, 9), 'import'));
const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

const STORY = 'I kept the budget in Excel for the Chess Club. We paid for two tournaments with it.';
const proposal = (quote: string, about: 'did' | 'result' = 'did') => ({
  title: null,
  organisation: null,
  start: null,
  end: null,
  facts: [{ text: quote, quote, about, metric: null, tools: [] }],
});

describe.skipIf(DATABASE_URL === undefined)('T-741 experience note workflows', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const requests: TransportRequest[] = [];
  let reply: (req: TransportRequest) => unknown = () => proposal('x');
  let before: () => Promise<void> = () => Promise.resolve();
  let read: ReturnType<typeof registerExperienceNoteRead>;
  let readNoConsent: ReturnType<typeof registerExperienceNoteRead>;
  let purge: ReturnType<typeof registerExperienceNotePurge>;

  const transport: ModelTransport = {
    kind: 'replay',
    send: async (req) => {
      requests.push(req);
      await before();
      return {
        text: JSON.stringify(reply(req)),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: USAGE,
      };
    },
  };
  const gatewayWith = (consent: ConsentPort) =>
    createGateway({ consent, transport, ledger: createMemoryLedger() });

  const newNote = async (words: string, label = 'club') => {
    const id = randomUUID();
    const { key, wrapped } = await KEYS.create(user, id);
    const encText = encryptField(key, noteTextRef(user, id), words);
    key.destroy();
    await tdb.pool.query('DELETE FROM experience_notes WHERE user_id = $1', [user]);
    await data.withUserTx(user, (tx) =>
      insertNote(
        tx,
        { id, userId: user, label: label as 'club', encText, wrappedKey: wrapped },
        testTraceOrigin(),
      ),
    );
    return id;
  };
  const row = async (id: string) =>
    (
      await tdb.pool.query<{
        status: string;
        round: number;
        asked: string | null;
        error_code: string | null;
        enc_reading: Uint8Array | null;
      }>(
        'SELECT status, round, asked, error_code, enc_reading FROM experience_notes WHERE id = $1',
        [id],
      )
    ).rows[0];
  const reading = async (id: string) => {
    const r = await row(id);
    const key = await KEYS.open(
      user,
      id,
      (
        await tdb.pool.query<{ k: Buffer }>(
          'SELECT wrapped_key AS k FROM experience_notes WHERE id = $1',
          [id],
        )
      ).rows[0]?.k as Buffer,
    );
    return JSON.parse(
      decryptField<string>(key, noteReadingRef(user, id), r?.enc_reading as never),
    ) as { facts: { text: string; about: string }[] };
  };
  const run = (id: string, round: 1 | 2 = 1, wf = read) =>
    wf.run({ noteId: id, userId: user, round }, { workflowId: `t-${randomUUID()}` });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'e@x.test',
    ]);
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    read = registerExperienceNoteRead(
      { data, noteKeys: KEYS, gateway: gatewayWith(allowAllConsent()) },
      'test',
    );
    readNoConsent = registerExperienceNoteRead(
      { data, noteKeys: KEYS, gateway: gatewayWith(denyAllConsent()) },
      'noconsent',
    );
    purge = registerExperienceNotePurge({ data }, 'test');
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('reads a story: the model gets the words only, the reading is stored under the note key, a missing result is asked', async () => {
    const id = await newNote(STORY, 'part_time_job');
    reply = () => proposal('I kept the budget in Excel for the Chess Club');
    requests.length = 0;
    expect(await run(id)).toEqual({ status: 'question' });
    expect(await row(id)).toMatchObject({
      status: 'question',
      asked: 'result',
      round: 1,
      error_code: null,
    });
    expect((await reading(id)).facts).toEqual([
      expect.objectContaining({
        text: 'I kept the budget in Excel for the Chess Club',
        about: 'did',
      }),
    ]);
    expect(requests).toHaveLength(1);
    const sent = JSON.stringify(requests[0]);
    expect(sent).toContain('Chess Club');
    expect(sent).not.toContain('part_time_job');
  }, 60_000);

  it('is ready when a did line and a result line were read', async () => {
    const id = await newNote(STORY);
    reply = () => ({
      ...proposal('I kept the budget in Excel for the Chess Club'),
      facts: [
        {
          text: 'I kept the budget in Excel for the Chess Club',
          quote: 'I kept the budget in Excel for the Chess Club',
          about: 'did',
          metric: null,
          tools: ['Excel'],
        },
        {
          text: 'We paid for two tournaments with it',
          quote: 'We paid for two tournaments with it',
          about: 'result',
          metric: null,
          tools: [],
        },
      ],
    });
    expect(await run(id)).toEqual({ status: 'ready' });
    expect(await row(id)).toMatchObject({ status: 'ready', asked: null });
  }, 60_000);

  it('drops what the words do not hold, and round 2 with nothing found ends as nothing_found', async () => {
    const id = await newNote(STORY);
    reply = () => proposal('I led a team of 50 engineers');
    // Round 1 with nothing found still asks the one question.
    expect(await run(id)).toEqual({ status: 'question' });
    expect((await reading(id)).facts).toEqual([]);
    await tdb.pool.query(
      "UPDATE experience_notes SET round = 2, status = 'reading' WHERE id = $1",
      [id],
    );
    expect(await run(id, 2)).toEqual({ status: 'failed', error: 'nothing_found' });
    expect(await row(id)).toMatchObject({ status: 'failed', error_code: 'nothing_found' });
  }, 60_000);

  it('writes nothing to a note that was deleted or answered while the model was working', async () => {
    const gone = await newNote(STORY);
    reply = () => proposal('I kept the budget in Excel for the Chess Club');
    before = async () => {
      await tdb.pool.query('DELETE FROM experience_notes WHERE id = $1', [gone]);
    };
    expect(await run(gone)).toEqual({ status: 'gone' });
    expect(await row(gone)).toBeUndefined();
    const answered = await newNote(STORY);
    before = async () => {
      await tdb.pool.query('UPDATE experience_notes SET round = 2 WHERE id = $1', [answered]);
    };
    expect(await run(answered)).toEqual({ status: 'gone' });
    expect(await row(answered)).toMatchObject({ status: 'reading', round: 2, enc_reading: null });
    before = () => Promise.resolve();
  }, 60_000);

  it('a note whose consent went away is deleted, and a note that is not in this round is left alone', async () => {
    const id = await newNote(STORY);
    expect(await run(id, 1, readNoConsent)).toEqual({ status: 'gone' });
    expect(await row(id)).toBeUndefined();
    const other = await newNote(STORY);
    expect(await run(other, 2)).toEqual({ status: 'gone' });
    expect(await row(other)).toMatchObject({ status: 'reading', round: 1 });
  }, 60_000);

  it('a failing model ends as read_failed, never left reading', async () => {
    const id = await newNote(STORY);
    reply = () => {
      throw new Error('provider down');
    };
    expect(await run(id)).toEqual({ status: 'failed', error: 'read_failed' });
    expect(await row(id)).toMatchObject({ status: 'failed', error_code: 'read_failed' });
  }, 60_000);

  it('DBOS system tables hold no words or reading (TM-DB-06)', async () => {
    const tables = await tdb.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'dbos' AND table_type = 'BASE TABLE'",
    );
    let seen = 0;
    for (const { table_name } of tables.rows) {
      const rows = await tdb.pool.query<{ t: string }>(
        `SELECT t::text AS t FROM dbos."${table_name}" t`,
      );
      seen += rows.rowCount ?? 0;
      for (const { t } of rows.rows)
        for (const n of ['Excel', 'Chess Club', 'tournaments'])
          expect(t, table_name).not.toContain(n);
    }
    expect(seen).toBeGreaterThan(0);
  }, 60_000);

  it('the purge deletes only a note past its 24 hours, and a second run is a no-op', async () => {
    const id = await newNote(STORY);
    const go = () =>
      purge.run(
        { noteId: id, userId: user, purgeAfterMs: Date.now() - 1 },
        { workflowId: `p-${randomUUID()}` },
      );
    expect(await go()).toEqual({ noteId: id, purged: false });
    await tdb.pool.query(
      "UPDATE experience_notes SET created_at = now() - interval '25 hours' WHERE id = $1",
      [id],
    );
    expect(await go()).toEqual({ noteId: id, purged: true });
    expect(await row(id)).toBeUndefined();
    expect(await go()).toEqual({ noteId: id, purged: false });
  }, 60_000);
});
