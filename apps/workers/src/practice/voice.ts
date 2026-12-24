/**
 * Voice answers (T-602 design section 3). A spoken answer is a clean audio object in our bucket:
 * start a batch transcription, poll it, keep the transcript and the numbers derived from the word
 * timings (never the timings), then delete the audio from both buckets, delete the provider job
 * and its output, and hand the session to scoring. The audio is deleted whatever happened: a
 * failed, empty or too-short answer loses its recording the same way. Anything left behind by a
 * crash is caught by the sweeper (under 24 h). Provider output never passes through a workflow
 * step result: the poll step saves the transcript itself and returns only a state, so transcripts
 * are not copied into the workflow engine's checkpoints.
 */
import { speechMetrics } from '@autopilot/core';
import { PRACTICE_TEXT_MIN_WORDS, PRACTICE_VOICE_MAX_MS } from '@autopilot/contracts';
import {
  failPracticeSession,
  getVoiceJob,
  recordUsage,
  saveTranscript,
  setSttJob,
  unlinkOwnAudio,
  type DataAccess,
} from '@autopilot/db';
import {
  SttConsentError,
  jobUuid,
  newJobId,
  type SpeechToText,
  type SttWord,
} from '@autopilot/speech';
import type { AudioStore } from './audio-store.js';

export interface VoiceDeps {
  readonly data: DataAccess;
  readonly stt: SpeechToText;
  readonly audio: AudioStore;
  /** The clean bucket the audio object is read from and the provider output goes to. */
  readonly cleanBucket: string;
  /** False when the opt-out or sweep check is not fresh and ok: no audio is sent anywhere. */
  readonly voiceAllowed: (userId: string) => Promise<boolean>;
  readonly now?: () => Date;
}

/** Durable-execution hooks: the workflow passes DBOS steps and sleeps, tests pass plain calls. */
export interface VoiceControl {
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(ms: number): Promise<void>;
}

export type VoiceOutcome = 'ready_to_score' | 'failed' | 'skipped';

/** Poll delays: 2, 4, 8 s, then 15 s, for at most 10 minutes in all. */
export function pollDelaysMs(): number[] {
  const out: number[] = [];
  let total = 0;
  for (let d = 2_000; total < 600_000; d = Math.min(d * 2, 15_000)) {
    out.push(d);
    total += d;
  }
  return out;
}

/**
 * The answer's real length: the longer of the client's claim and the end of the last word the
 * provider heard. The claim alone is client input, so a client that understates it would be
 * metered (and capped) on less than the provider transcribed.
 */
export function spokenMs(claimedMs: number | null, words: readonly SttWord[]): number {
  const lastEnd = words.reduce((m, w) => Math.max(m, w.endMs), 0);
  return Math.max(claimedMs ?? 0, lastEnd);
}

type Req = { readonly userId: string; readonly sessionId: string };
type PollState = 'running' | 'saved' | 'failed';

async function start(deps: VoiceDeps, req: Req): Promise<'started' | 'failed' | 'skipped'> {
  const job = await deps.data.withUserTx(req.userId, (tx) => getVoiceJob(tx, req.sessionId));
  if (job === null || job.status !== 'transcribing') return 'skipped';
  if (job.objectKey === null) return 'failed';
  if (!(await deps.voiceAllowed(req.userId))) {
    await deps.data.withUserTx(req.userId, (tx) =>
      failPracticeSession(tx, req.sessionId, 'stt_failed'),
    );
    return 'failed';
  }
  // The column keeps the uuid; the provider job is `stt-<uuid>` (no user or session id in it).
  const fresh = jobUuid(newJobId()) ?? '';
  const stored = await deps.data.withUserTx(req.userId, (tx) =>
    setSttJob(tx, req.sessionId, fresh),
  );
  const jobId = `stt-${stored}`;
  // Starting an already started job id is the provider's idempotent no-op; a replay is harmless.
  try {
    await deps.stt.start({
      jobId,
      object: { bucket: deps.cleanBucket, key: job.objectKey },
      format: 'webm',
    });
  } catch (err) {
    // T-924: the user withdrew (or never granted) AI use, so nothing was sent to the provider. The
    // answer is not transcribed; the session ends as failed and Settings explains why.
    if (!(err instanceof SttConsentError)) throw err;
    await deps.data.withUserTx(req.userId, (tx) =>
      failPracticeSession(tx, req.sessionId, 'stt_failed'),
    );
    return 'failed';
  }
  return 'started';
}

async function pollAndSave(deps: VoiceDeps, req: Req): Promise<PollState> {
  const job = await deps.data.withUserTx(req.userId, (tx) => getVoiceJob(tx, req.sessionId));
  if (job?.sttJobId == null) return 'failed';
  const result = await deps.stt.poll(`stt-${job.sttJobId}`);
  if (result === 'running') return 'running';
  if ('failed' in result) {
    await deps.data.withUserTx(req.userId, (tx) =>
      failPracticeSession(tx, req.sessionId, 'stt_failed'),
    );
    return 'failed';
  }
  const at = deps.now?.() ?? new Date();
  const ms = spokenMs(job.durationMs, result.words);
  // Metered on the real length, in the same transaction as the outcome it belongs to.
  const meter = (tx: Parameters<typeof recordUsage>[0]) =>
    ms > 0
      ? recordUsage(tx, {
          userId: req.userId,
          meter: 'voice_seconds',
          quantity: Math.max(1, Math.ceil(ms / 1000)),
          sourceId: req.sessionId,
          at,
        })
      : Promise.resolve();
  // Every answer the provider transcribed is metered, kept or not: otherwise long silence, noise
  // or an over-long answer would be transcribed for free.
  const failMetered = async (failure: 'too_long' | 'no_speech' | 'too_short') => {
    await deps.data.withUserTx(req.userId, async (tx) => {
      await failPracticeSession(tx, req.sessionId, failure);
      await meter(tx);
    });
    return 'failed' as const;
  };
  if (ms > PRACTICE_VOICE_MAX_MS) return failMetered('too_long');
  const metrics = speechMetrics(result.words);
  if (metrics.words === 0) return failMetered('no_speech');
  if (metrics.words < PRACTICE_TEXT_MIN_WORDS) return failMetered('too_short');
  const transcript = result.text.trim();
  await deps.data.withUserTx(req.userId, async (tx) => {
    await saveTranscript(tx, req.sessionId, {
      transcript,
      metrics,
      sttProvider: deps.stt.provider,
    });
    await meter(tx);
  });
  return 'saved';
}

/** Deletes the recording from both buckets, then clears the link and the file row. Idempotent. */
async function deleteAudio(deps: VoiceDeps, req: Req): Promise<void> {
  const job = await deps.data.withUserTx(req.userId, (tx) => getVoiceJob(tx, req.sessionId));
  if (job?.objectKey != null) await deps.audio.deleteEverywhere(job.objectKey);
  await deps.data.withUserTx(req.userId, (tx) => unlinkOwnAudio(tx, req.sessionId));
}

async function cleanupJob(deps: VoiceDeps, req: Req): Promise<void> {
  const job = await deps.data.withUserTx(req.userId, (tx) => getVoiceJob(tx, req.sessionId));
  if (job?.sttJobId != null) await deps.stt.cleanup(`stt-${job.sttJobId}`);
}

export async function runVoicePath(
  deps: VoiceDeps,
  ctl: VoiceControl,
  req: Req,
): Promise<VoiceOutcome> {
  const started = await ctl.step('stt_start', () => start(deps, req));
  if (started === 'skipped') return 'skipped';
  let state: PollState = started === 'failed' ? 'failed' : 'running';
  if (state === 'running') {
    const delays = pollDelaysMs();
    for (let i = 0; i <= delays.length; i += 1) {
      state = await ctl.step(`stt_poll_${String(i)}`, () => pollAndSave(deps, req));
      if (state !== 'running') break;
      const delay = delays[i];
      if (delay !== undefined) await ctl.sleep(delay);
    }
    if (state === 'running') {
      // Ten minutes without a result: give up, and delete everything below.
      await ctl.step('stt_timeout', () =>
        deps.data.withUserTx(req.userId, (tx) =>
          failPracticeSession(tx, req.sessionId, 'stt_failed'),
        ),
      );
      state = 'failed';
    }
  }
  await ctl.step('delete_audio', () => deleteAudio(deps, req));
  await ctl.step('cleanup_job', () => cleanupJob(deps, req));
  return state === 'saved' ? 'ready_to_score' : 'failed';
}
