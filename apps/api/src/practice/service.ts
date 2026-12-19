/**
 * Interview practice service (T-602 design section 8). A session is one question answered once.
 * Typed answers go to the scoring workflow through the outbox (ids only); spoken answers need the
 * speech adapter and the voice flag (part 3), so until then a voice session answers 404
 * `voice_unavailable` and typing always works (AC 3). Question text comes only from our packs and
 * templates, never from the request. Nothing here logs a transcript.
 */
import {
  AppError,
  PRACTICE_TEXT_MIN_WORDS,
  type PracticeSessionView,
  type VoiceStatus,
} from '@autopilot/contracts';
import { tipsFor, wordCount, type PracticeScore } from '@autopilot/core';
import {
  acceptPracticeAnswer,
  answersSince,
  createPracticeSession,
  deletePracticeSession,
  enqueueOutbox,
  findPrepQuestion,
  hasVoiceConsent,
  loadEntitlements,
  recordVoiceConsent,
  voiceSecondsUsed,
  getPracticeSession,
  listDueSchedule,
  listPrepQuestions,
  practisedKeys,
  type PracticeSessionRow,
  type Tx,
} from '@autopilot/db';
import { injectCarrier } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { AnswerBody, PracticeService, QueueItem } from './types';

/** Answers a user may start in 24 hours (design section 8). */
export const ANSWERS_PER_DAY = 30;

export interface CommonQuestion {
  readonly id: string;
  readonly text: string;
}

export interface PracticeServiceOptions {
  /** The shared `_common` interview pack (reviewed YAML from packages/intents). */
  readonly common: readonly CommonQuestion[];
  /**
   * The `voice_practice` flag for this user, already guarded by the opt-out and sweep checks
   * (packages/config withFlagGuards). Default: off.
   */
  readonly voiceEnabled?: (userId: string) => Promise<boolean>;
  readonly now?: () => Date;
}

const db = (tx: UserTx): Tx => tx as Tx;

function toView(row: PracticeSessionRow): PracticeSessionView {
  const score = row.status === 'done' ? (row.rubricScores as PracticeScore | null) : null;
  return {
    id: row.id,
    mode: row.mode,
    status: row.status,
    failure: row.failure,
    questionKey: row.questionKey,
    questionText: row.questionText,
    transcript: row.transcript,
    score: score
      ? {
          overall: score.overall,
          dimensions: score.dimensions,
          modelScored: score.modelScored,
          tips: tipsFor(score),
          worked: score.verified.map((v) => ({ part: v.part, quote: v.quote })),
          metrics: score.metrics
            ? {
                speakingMs: score.metrics.speakingMs,
                words: score.metrics.words,
                wpm: score.metrics.wpm,
                fillers: score.metrics.fillerTotal,
              }
            : null,
        }
      : null,
    createdAt: row.createdAt,
  };
}

export function createPracticeService(opts: PracticeServiceOptions): PracticeService {
  const now = () => opts.now?.() ?? new Date();
  const commons = new Map(opts.common.map((q) => [q.id, q.text.slice(0, 400)]));

  async function questionText(tx: Tx, key: string): Promise<string | null> {
    const [kind, id = ''] = key.split(':') as [string, string | undefined];
    if (kind === 'common') return commons.get(id) ?? null;
    const q = await findPrepQuestion(tx, id);
    if (q === null) return null;
    return (kind === 'req') === (q.origin === 'req') ? q.text : null;
  }

  async function load(tx: Tx, id: string): Promise<PracticeSessionRow> {
    const row = await getPracticeSession(tx, id);
    if (row === null) throw new AppError('not_found', 'Not found');
    return row;
  }

  async function voiceLeft(t: Tx, userId: string): Promise<VoiceStatus> {
    const [ent, used, consented] = await Promise.all([
      loadEntitlements(t, userId),
      voiceSecondsUsed(t, now().toISOString().slice(0, 7)),
      hasVoiceConsent(t),
    ]);
    return {
      available: (await opts.voiceEnabled?.(userId)) ?? false,
      consented,
      secondsLeft: Math.max(0, ent.voiceMinutesMonth * 60 - used),
      maxAnswerSeconds: 180,
    };
  }

  /** Voice needs the guarded flag and the user's consent; otherwise it is simply not there. */
  async function requireVoice(t: Tx, userId: string): Promise<void> {
    if (!((await opts.voiceEnabled?.(userId)) ?? false))
      throw new AppError('not_found', 'Voice practice is not available');
    if (!(await hasVoiceConsent(t)))
      throw new AppError('forbidden', 'Voice practice needs your consent to record audio');
  }

  async function finish(
    t: Tx,
    userId: string,
    sessionId: string,
    accepted: Awaited<ReturnType<typeof acceptPracticeAnswer>>,
  ): Promise<PracticeSessionView> {
    if (accepted === 'already_answered')
      throw new AppError('conflict', 'This session already has an answer');
    if (accepted !== 'accepted') throw new AppError('not_found', 'Not found');
    await enqueueOutbox(t, {
      userId,
      topic: 'workflow.practice',
      payload: { sessionId, userId, trace: injectCarrier() },
      idempotencyKey: `practice:${sessionId}`,
    });
    return toView(await load(t, sessionId));
  }

  return {
    async voiceStatus(tx, userId) {
      return voiceLeft(db(tx), userId);
    },

    async setVoiceConsent(tx, userId, granted) {
      const t = db(tx);
      await recordVoiceConsent(t, userId, granted);
      return voiceLeft(t, userId);
    },

    async owns(tx, _userId, sessionId) {
      return (await getPracticeSession(db(tx), sessionId)) !== null;
    },

    async create(tx, userId, body) {
      const t = db(tx);
      if (body.mode === 'voice') await requireVoice(t, userId);
      const text = await questionText(t, body.questionKey);
      if (text === null) throw new AppError('not_found', 'That question was not found');
      const id = await createPracticeSession(t, userId, {
        questionKey: body.questionKey,
        questionText: text,
        mode: body.mode,
      });
      return toView(await load(t, id));
    },

    async answer(tx, userId, sessionId, body: AnswerBody) {
      const t = db(tx);
      const row = await load(t, sessionId);
      const since = new Date(now().getTime() - 86_400_000);
      if (row.mode === 'voice') {
        if (body.fileId === undefined || body.durationMs === undefined)
          throw new AppError('invalid_request', 'A spoken answer needs a recording');
        await requireVoice(t, userId);
        const left = (await voiceLeft(t, userId)).secondsLeft;
        if (Math.ceil(body.durationMs / 1000) > left)
          throw new AppError('rate_limited', 'You have used this month’s voice practice', [
            { path: 'durationMs', code: 'voice_cap' },
          ]);
        if ((await answersSince(t, since)) >= ANSWERS_PER_DAY)
          throw new AppError('rate_limited', 'You have reached today’s practice limit');
        const accepted = await acceptPracticeAnswer(t, sessionId, {
          kind: 'voice',
          fileId: body.fileId,
          durationMs: body.durationMs,
        });
        return finish(t, userId, sessionId, accepted);
      }
      if (body.text === undefined)
        throw new AppError('invalid_request', 'A typed answer needs text');
      const text = body.text.trim();
      if (wordCount(text) < PRACTICE_TEXT_MIN_WORDS)
        throw new AppError('invalid_request', 'The answer is too short to score', [
          { path: 'text', code: 'too_short' },
        ]);
      if ((await answersSince(t, since)) >= ANSWERS_PER_DAY)
        throw new AppError('rate_limited', 'You have reached today’s practice limit');
      const accepted = await acceptPracticeAnswer(t, sessionId, { kind: 'text', text });
      return finish(t, userId, sessionId, accepted);
    },

    async get(tx, sessionId) {
      return toView(await load(db(tx), sessionId));
    },

    async delete(tx, sessionId) {
      // Audio objects are deleted with the file when voice ships (part 3); text has none.
      const gone = await deletePracticeSession(db(tx), sessionId);
      if (gone === false) throw new AppError('not_found', 'Not found');
    },

    async queue(tx): Promise<QueueItem[]> {
      const t = db(tx);
      const items: QueueItem[] = [];
      const seen = new Set<string>();
      const add = (i: QueueItem) => {
        if (items.length < 10 && !seen.has(i.questionKey)) {
          seen.add(i.questionKey);
          items.push(i);
        }
      };
      for (const d of await listDueSchedule(t, now(), 10)) {
        const text = await questionText(t, d.questionKey);
        if (text !== null)
          add({ questionKey: d.questionKey, questionText: text, reason: 'due', box: d.box });
      }
      const done = new Set(await practisedKeys(t));
      for (const q of await listPrepQuestions(t, 30)) {
        const key = `${q.origin}:${q.id}`;
        if (!done.has(key) && /^[A-Za-z0-9_-]{1,64}$/.test(q.id))
          add({ questionKey: key, questionText: q.text, reason: 'new_pack', box: null });
      }
      for (const q of opts.common) {
        const key = `common:${q.id}`;
        if (!done.has(key))
          add({
            questionKey: key,
            questionText: q.text.slice(0, 400),
            reason: 'common',
            box: null,
          });
      }
      return items;
    },
  };
}
