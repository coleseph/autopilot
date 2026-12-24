/**
 * Calls for interview practice (T-602 part 4), moved from apps/web/src/lib/practice-api.ts
 * (T-905). Every call goes through the API; the API decides ownership, consent and the daily cap.
 * The signed-URL PUT is the caller's (`io.put`), so this package has no fetch of its own.
 */
import {
  callRoute,
  practiceAnswer,
  practiceCreate,
  practiceDelete,
  practiceGet,
  practiceQueue,
  practiceVoiceConsent,
  practiceVoiceStatus,
  type PracticeSessionView,
  type VoiceStatus,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import { uploadFile, type Clock, type UploadTarget } from '../files.js';
import type { Outcome } from '../outcome.js';

export type QueueItems = Awaited<ReturnType<typeof loadQueue>> extends Outcome<infer T> ? T : never;

export function loadQueue(call: Call) {
  return call(async (opts) => (await callRoute(practiceQueue, undefined, opts)).items);
}

export function createSession(
  call: Call,
  questionKey: string,
  mode: 'text' | 'voice' = 'text',
): Promise<Outcome<PracticeSessionView>> {
  return call((opts) => callRoute(practiceCreate, { body: { questionKey, mode } }, opts));
}

export function loadVoiceStatus(call: Call): Promise<Outcome<VoiceStatus>> {
  return call((opts) => callRoute(practiceVoiceStatus, undefined, opts));
}

export function setVoiceConsent(call: Call, granted: boolean): Promise<Outcome<VoiceStatus>> {
  return call((opts) => callRoute(practiceVoiceConsent, { body: { granted } }, opts));
}

/** The recording formats the file policy accepts, by the type the client reports. */
const AUDIO_TYPES: Readonly<Record<string, string>> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
};

/** `audio/webm;codecs=opus` becomes `audio/webm`; anything the policy does not take becomes null. */
export function audioType(raw: string): string | null {
  const base = (raw.split(';')[0] ?? '').trim().toLowerCase();
  return Object.hasOwn(AUDIO_TYPES, base) ? base : null;
}

export interface VoiceAnswer {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly durationMs: number;
}

/** What the platform supplies for the upload: the PUT to the signed URL, and the clock for the scan wait. */
export interface VoiceIo {
  readonly put: (target: UploadTarget, bytes: Uint8Array) => Promise<boolean>;
  readonly clock: Clock;
}

/**
 * Sends one spoken answer: ask for a signed upload, PUT the bytes (the API's own headers carry the
 * 24 h retention tag), queue the scan and wait for the worker's verdict, then answer with the file.
 * The client never holds storage credentials.
 */
export function submitVoice(
  call: Call,
  sessionId: string,
  audio: VoiceAnswer,
  io: VoiceIo,
): Promise<Outcome<PracticeSessionView>> {
  const type = audioType(audio.contentType);
  if (type === null || audio.bytes.byteLength === 0)
    return Promise.resolve({ ok: false, reason: 'invalid' });
  return call(async (opts) => {
    const fileId = await uploadFile(
      opts,
      {
        meta: {
          purpose: 'audio',
          filename: `answer.${AUDIO_TYPES[type] ?? 'webm'}`,
          contentType: type,
          sizeBytes: audio.bytes.byteLength,
        },
        put: (target) => io.put(target, audio.bytes),
      },
      io.clock,
    );
    return callRoute(
      practiceAnswer,
      { params: { sessionId }, body: { fileId, durationMs: audio.durationMs } },
      opts,
    );
  });
}

export function loadSession(call: Call, sessionId: string): Promise<Outcome<PracticeSessionView>> {
  return call((opts) => callRoute(practiceGet, { params: { sessionId } }, opts));
}

export function submitText(
  call: Call,
  sessionId: string,
  text: string,
): Promise<Outcome<PracticeSessionView>> {
  return call((opts) => callRoute(practiceAnswer, { params: { sessionId }, body: { text } }, opts));
}

export function deleteSession(call: Call, sessionId: string): Promise<Outcome<true>> {
  return call(
    async (opts) => (await callRoute(practiceDelete, { params: { sessionId } }, opts)).ok,
  );
}
