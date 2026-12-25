/**
 * Practice scoring (T-602 design sections 3, 5 and 6; typed answers, and spoken ones once transcribed). Loads the session inside the
 * user's transaction, then, outside any transaction, asks the model for one categorical judgement
 * unless this user already has one for the same answer (the score cache is the user's own
 * sessions, never shared). The rubric in packages/core turns verified quotes into scores; the
 * feedback is the fixed tip library. The transcript is never logged or put on a span. If the model
 * fails after one retry, the code dimensions still stand and the session says `score_unavailable`.
 */
import {
  RUBRIC_VERSION,
  afterAnswer,
  isBox,
  scoreKeyMaterial,
  scorePractice,
  tipsFor,
  type Judgement,
} from '@autopilot/core';
import {
  completePracticeSession,
  failPracticeSession,
  findCachedJudgement,
  getPracticeSession,
  getScheduleBox,
  upsertSchedule,
  type DataAccess,
} from '@autopilot/db';
import {
  PRACTICE_LIMITS,
  ScorePracticeAnswerOutput,
  isLlmError,
  scorePracticeAnswer,
  type Gateway,
} from '@autopilot/llm-gateway';
import { withSpan } from '@autopilot/observability';
import { createHash } from 'node:crypto';
import * as z from 'zod/v4';

/** The numbers the transcribe step keeps (packages/core SpeechMetrics). */
const SpeechMetricsSchema = z.object({
  speakingMs: z.number().nonnegative(),
  words: z.number().int().nonnegative(),
  wpm: z.number().nonnegative(),
  fillers: z.record(z.string(), z.number().int().nonnegative()),
  fillerTotal: z.number().int().nonnegative(),
});

export interface PracticeDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway;
  readonly now?: () => Date;
}

export type PracticeOutcome =
  | {
      readonly kind: 'done';
      readonly overall: number;
      readonly modelScored: boolean;
      readonly cached: boolean;
    }
  | { readonly kind: 'skipped'; readonly reason: 'not_found' | 'not_scoring' }
  | { readonly kind: 'failed'; readonly failure: 'too_long' | 'too_short' };

export async function scorePracticeSession(
  deps: PracticeDeps,
  req: { readonly userId: string; readonly sessionId: string },
): Promise<PracticeOutcome> {
  return withSpan(
    'practice.score',
    async (span) => {
      const out = await run(deps, req);
      span.setAttribute('outcome', out.kind);
      return out;
    },
    { sessionId: req.sessionId },
  );
}

async function judge(
  deps: PracticeDeps,
  userId: string,
  question: string,
  transcript: string,
): Promise<Judgement | null> {
  // One retry on invalid output; a refusal, budget stop or provider failure is not retried.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await deps.gateway.run(
        scorePracticeAnswer,
        { userId },
        { question, transcript, stories: [] },
      );
      return ScorePracticeAnswerOutput.parse(result.output);
    } catch (err) {
      if (isLlmError(err, 'schema_invalid') && attempt === 1) continue;
      if (isLlmError(err)) return null;
      throw err;
    }
  }
  return null;
}

/** The model's judgement of the answer: the one scored before for this text, or a fresh one. */
async function judgementFor(
  deps: PracticeDeps,
  userId: string,
  sessionId: string,
  session: { readonly questionKey: string; readonly questionText: string },
  transcript: string,
): Promise<{ scoreKey: string; judgement: Judgement | null; cached: boolean }> {
  const scoreKey = createHash('sha256')
    .update(scoreKeyMaterial(session.questionKey, transcript))
    .digest('hex');
  const cachedRaw = await deps.data.withUserTx(userId, (tx) =>
    findCachedJudgement(tx, scoreKey, RUBRIC_VERSION, sessionId),
  );
  const cached = ScorePracticeAnswerOutput.safeParse(cachedRaw);
  const judgement: Judgement | null = cached.success
    ? cached.data
    : await judge(deps, userId, session.questionText, transcript);
  return { scoreKey, judgement, cached: cached.success };
}

async function saveScore(
  deps: PracticeDeps,
  req: { readonly userId: string; readonly sessionId: string },
  r: {
    readonly session: { readonly questionKey: string };
    readonly transcript: string;
    readonly score: ReturnType<typeof scorePractice>;
    readonly tips: ReturnType<typeof tipsFor>;
    readonly judgement: Judgement | null;
    readonly scoreKey: string;
    readonly now: Date;
  },
): Promise<void> {
  const { session, transcript, score, tips, judgement, scoreKey } = r;
  await deps.data.withUserTx(req.userId, async (tx) => {
    await completePracticeSession(tx, req.sessionId, {
      transcript,
      metrics: score.metrics ?? { words: transcript.split(/\s+/).length },
      judgement,
      rubricScores: score,
      feedback: JSON.stringify({ tips, worked: score.verified }),
      scoreKey,
      rubricVersion: RUBRIC_VERSION,
      sttProvider: null,
      failure: judgement === null ? 'score_unavailable' : null,
    });
    if (judgement !== null) {
      const prev = await getScheduleBox(tx, session.questionKey);
      const next = afterAnswer(prev !== null && isBox(prev) ? prev : null, score.overall, r.now);
      await upsertSchedule(tx, req.userId, {
        questionKey: session.questionKey,
        box: next.box,
        dueAt: next.dueAt,
        lastScore: score.overall,
        sessionId: req.sessionId,
      });
    }
  });
}

async function run(
  deps: PracticeDeps,
  req: { readonly userId: string; readonly sessionId: string },
): Promise<PracticeOutcome> {
  const now = deps.now ?? (() => new Date());
  const session = await deps.data.withUserTx(req.userId, (tx) =>
    getPracticeSession(tx, req.sessionId),
  );
  if (session === null) return { kind: 'skipped', reason: 'not_found' };
  if (session.status !== 'scoring' || session.transcript === null)
    return { kind: 'skipped', reason: 'not_scoring' };
  const transcript = session.transcript.trim();
  if (transcript.length > PRACTICE_LIMITS.transcriptChars) {
    await deps.data.withUserTx(req.userId, (tx) =>
      failPracticeSession(tx, req.sessionId, 'too_long'),
    );
    return { kind: 'failed', failure: 'too_long' };
  }

  const { scoreKey, judgement, cached } = await judgementFor(
    deps,
    req.userId,
    req.sessionId,
    session,
    transcript,
  );

  const voiceMetrics =
    session.mode === 'voice' ? SpeechMetricsSchema.safeParse(session.metrics) : null;
  const score = scorePractice(
    voiceMetrics?.success
      ? { mode: 'voice', transcript, metrics: voiceMetrics.data, judgement }
      : { mode: 'text', transcript, judgement },
  );
  const tips = tipsFor(score);
  await saveScore(deps, req, { session, transcript, score, tips, judgement, scoreKey, now: now() });
  return {
    kind: 'done',
    overall: score.overall,
    modelScored: judgement !== null,
    cached,
  };
}
