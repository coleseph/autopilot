/**
 * T-602 voice answers (AC 1, AC 5, AC 6) against a real database, the fake speech adapter and a
 * recording audio store: the transcript and numbers are kept, the audio goes from both buckets
 * whatever the outcome, job names carry no ids, and the usage meter counts spoken seconds.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { getPracticeSession, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { createGateway, createMemoryLedger, type ModelTransport } from '@autopilot/llm-gateway';
import { FakeSpeechToText, type FakeTranscript } from '@autopilot/speech/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import type { AudioStore } from './audio-store.js';
import { scorePracticeSession } from './score.js';
import { runVoicePath, type VoiceControl, type VoiceDeps } from './voice.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const ctl: VoiceControl = { step: (_n, fn) => fn(), sleep: () => Promise.resolve() };

const spoken = (n: number, text = 'word', stepMs = 400): FakeTranscript => {
  const words = Array.from({ length: n }, (_, i) => ({
    text: i === 0 ? 'Um' : text,
    startMs: i * stepMs,
    endMs: i * stepMs + 300,
    confidence: 0.98,
    kind: 'word' as const,
  }));
  return { words, text: words.map((w) => w.text).join(' ') };
};

const judgement = () => ({
  star: {
    situation: { present: false, quote: '' },
    task: { present: false, quote: '' },
    action: { present: false, quote: '' },
    result: { present: false, quote: '' },
  },
  specificity: 'some',
  specificityQuotes: [],
  measurableResult: { present: false, quote: '' },
  relevance: 'partial',
});
const transport: ModelTransport = {
  kind: 'replay',
  send: () =>
    Promise.resolve({
      text: JSON.stringify(judgement()),
      stopReason: 'end_turn',
      refusalCategory: null,
      usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }),
};

describe.skipIf(DATABASE_URL === undefined)('T-602 runVoicePath', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const deleted: string[] = [];
  const audio: AudioStore = {
    deleteEverywhere: (key) => {
      deleted.push(key);
      return Promise.resolve();
    },
    deleteSttOlderThan: () => Promise.resolve(0),
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_v',
      'v@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const session = async () => {
    const key = `users/${user}/audio/${randomUUID()}`;
    const fileId = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status)
         VALUES ($1, 'audio', $2, 'x', 'clean') RETURNING id`,
        [user, key],
      )
    ).rows[0]?.id;
    const id = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO practice_sessions (user_id, question_key, question_text, mode, status, audio_file_id, duration_ms)
         VALUES ($1, 'common:x', 'Tell me about a time you led a project.', 'voice', 'transcribing', $2, 61000) RETURNING id`,
        [user, fileId],
      )
    ).rows[0]?.id;
    return { id: id ?? '', fileId: fileId ?? '', key };
  };
  const deps = (stt: FakeSpeechToText, over: Partial<VoiceDeps> = {}): VoiceDeps => ({
    data,
    stt,
    audio,
    cleanBucket: 'clean-bucket',
    voiceAllowed: () => Promise.resolve(true),
    ...over,
  });
  const fileExists = async (id: string) =>
    ((await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [id])).rowCount ?? 0) > 0;
  const row = (id: string) => data.withUserTx(user, (tx) => getPracticeSession(tx, id));

  it('transcribes, keeps numbers, deletes the audio and the job, then scores', async () => {
    const s = await session();
    const stt = new FakeSpeechToText({ transcript: () => spoken(40) });
    const out = await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id });
    expect(out).toBe('ready_to_score');
    const after = await row(s.id);
    expect(after?.status).toBe('scoring');
    expect(after?.transcript?.split(' ')).toHaveLength(40);
    expect(after?.metrics).toMatchObject({ words: 40, fillerTotal: 1 });
    expect(after?.audioFileId).toBeNull();
    expect(after?.audioDeletedAt).not.toBeNull();
    expect(deleted).toContain(s.key);
    expect(await fileExists(s.fileId)).toBe(false);
    expect(stt.cleaned).toHaveLength(1);
    // The job name carries no user or session id; the output key is derived from it.
    const jobId = stt.started[0]?.jobId ?? '';
    expect(jobId).toMatch(/^stt-[0-9a-f-]{36}$/);
    expect(jobId).not.toContain(user);
    expect(jobId).not.toContain(s.id);
    expect(stt.started[0]?.object).toEqual({ bucket: 'clean-bucket', key: s.key });
    // Spoken seconds are metered once per session.
    const usage = await tdb.pool.query<{ quantity: string }>(
      "SELECT quantity FROM usage_ledger WHERE meter = 'voice_seconds' AND source_id = $1",
      [s.id],
    );
    expect(usage.rows.map((r) => Number(r.quantity))).toEqual([61]);

    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    const scored = await scorePracticeSession({ data, gateway }, { userId: user, sessionId: s.id });
    expect(scored).toMatchObject({ kind: 'done', modelScored: true });
    const done = await row(s.id);
    expect(done?.status).toBe('done');
    const scores = done?.rubricScores as {
      dimensions: { pace: number | null; fillers: number | null };
    };
    expect(scores.dimensions.pace).not.toBeNull();
    expect(scores.dimensions.fillers).not.toBeNull();
  });

  const metered = async (id: string) =>
    (
      await tdb.pool.query<{ quantity: string }>(
        "SELECT quantity FROM usage_ledger WHERE meter = 'voice_seconds' AND source_id = $1",
        [id],
      )
    ).rows.map((r) => Number(r.quantity));

  it('meters the transcript length when it is longer than the claimed duration', async () => {
    const s = await session(); // claims 61 s
    // 40 words, the last ending at 39 * 2300 + 300 = 90 000 ms.
    const stt = new FakeSpeechToText({ transcript: () => spoken(40, 'word', 2300) });
    const out = await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id });
    expect(out).toBe('ready_to_score');
    expect(await metered(s.id)).toEqual([90]);
  });

  it('fails an answer whose real length is over 180 s, meters it, and deletes the audio', async () => {
    const s = await session(); // claims 61 s
    // The last word ends at 39 * 4700 + 300 = 183 600 ms.
    const stt = new FakeSpeechToText({ transcript: () => spoken(40, 'word', 4700) });
    const out = await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id });
    expect(out).toBe('failed');
    const after = await row(s.id);
    expect(after).toMatchObject({ status: 'failed', failure: 'too_long' });
    expect(after?.transcript ?? null).toBeNull();
    expect(await metered(s.id)).toEqual([184]);
    expect(deleted).toContain(s.key);
    expect(await fileExists(s.fileId)).toBe(false);
    expect(stt.cleaned).toHaveLength(1);
  });

  it('a replay finds nothing to do', async () => {
    const s = await session();
    const stt = new FakeSpeechToText({ transcript: () => spoken(40) });
    await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id });
    expect(await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id })).toBe('skipped');
    expect(stt.started).toHaveLength(1);
  });

  it.each([
    ['no speech', () => spoken(0), 'no_speech', [61]],
    ['too short', () => spoken(5), 'too_short', [61]],
    ['provider failure', () => 'provider_failed' as const, 'stt_failed', []],
  ])('%s fails the session and still deletes the audio', async (_n, transcript, failure, usage) => {
    const s = await session();
    const stt = new FakeSpeechToText({ transcript });
    const out = await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id });
    expect(out).toBe('failed');
    expect(await row(s.id)).toMatchObject({ status: 'failed', failure });
    // Transcribed audio is metered even when nothing is kept; a provider failure is not.
    expect(await metered(s.id)).toEqual(usage);
    expect(deleted).toContain(s.key);
    expect(await fileExists(s.fileId)).toBe(false);
    expect(stt.cleaned).toHaveLength(1);
  });

  it('sends no audio anywhere when the voice checks are not fresh and ok', async () => {
    const s = await session();
    const stt = new FakeSpeechToText();
    const out = await runVoicePath(deps(stt, { voiceAllowed: () => Promise.resolve(false) }), ctl, {
      userId: user,
      sessionId: s.id,
    });
    expect(out).toBe('failed');
    expect(stt.started).toHaveLength(0);
    expect(await row(s.id)).toMatchObject({ status: 'failed', failure: 'stt_failed' });
    expect(deleted).toContain(s.key);
    expect(await fileExists(s.fileId)).toBe(false);
  });

  it('gives up after ten minutes of waiting and deletes the audio', async () => {
    const s = await session();
    const stt = new FakeSpeechToText({ runningPolls: 10_000, transcript: () => spoken(40) });
    const out = await runVoicePath(deps(stt), ctl, { userId: user, sessionId: s.id });
    expect(out).toBe('failed');
    expect(await row(s.id)).toMatchObject({ status: 'failed', failure: 'stt_failed' });
    expect(await fileExists(s.fileId)).toBe(false);
  });
});
