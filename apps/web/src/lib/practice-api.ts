/**
 * Server-side calls for interview practice (T-602 part 4). Every call goes through the API with
 * the visitor's own cookies and CSRF token; the API decides ownership, consent and the daily cap.
 */
import {
  callRoute,
  filesComplete,
  filesCreateUpload,
  practiceVoiceConsent,
  practiceVoiceStatus,
  type VoiceStatus,
  practiceAnswer,
  practiceCreate,
  practiceDelete,
  practiceGet,
  practiceQueue,
  type PracticeSessionView,
} from '@autopilot/contracts';
import { waitForCleanFile } from './file-scan.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type QueueItems = Awaited<ReturnType<typeof loadQueue>> extends Outcome<infer T> ? T : never;

export function loadQueue(deps: SupportApiDeps) {
  return call(deps, async (opts) => (await callRoute(practiceQueue, undefined, opts)).items);
}

export function createSession(
  deps: SupportApiDeps,
  questionKey: string,
  mode: 'text' | 'voice' = 'text',
): Promise<Outcome<PracticeSessionView>> {
  return call(deps, (opts) => callRoute(practiceCreate, { body: { questionKey, mode } }, opts));
}

export function loadVoiceStatus(deps: SupportApiDeps): Promise<Outcome<VoiceStatus>> {
  return call(deps, (opts) => callRoute(practiceVoiceStatus, undefined, opts));
}

export function setVoiceConsent(
  deps: SupportApiDeps,
  granted: boolean,
): Promise<Outcome<VoiceStatus>> {
  return call(deps, (opts) => callRoute(practiceVoiceConsent, { body: { granted } }, opts));
}

/** The recording formats the file policy accepts, by the type the browser reports. */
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

/**
 * Sends one spoken answer: ask for a signed upload, PUT the bytes (the API's own headers carry
 * the 24 h retention tag), queue the scan and wait for the worker's verdict, then answer with the file. The browser never
 * talks to storage or holds a signed URL, so the page CSP stays tight.
 */
export function submitVoice(
  deps: SupportApiDeps,
  sessionId: string,
  audio: VoiceAnswer,
): Promise<Outcome<PracticeSessionView>> {
  const type = audioType(audio.contentType);
  if (type === null || audio.bytes.byteLength === 0)
    return Promise.resolve({ ok: false, reason: 'invalid' });
  return call(deps, async (opts) => {
    const up = await callRoute(
      filesCreateUpload,
      {
        body: {
          purpose: 'audio',
          filename: `answer.${AUDIO_TYPES[type] ?? 'webm'}`,
          contentType: type,
          sizeBytes: audio.bytes.byteLength,
        },
      },
      opts,
    );
    const put = await (deps.fetch ?? fetch)(up.uploadUrl, {
      method: 'PUT',
      headers: up.uploadHeaders,
      body: audio.bytes as unknown as BodyInit,
    });
    if (!put.ok) throw new Error('upload failed');
    await callRoute(filesComplete, { params: { id: up.fileId } }, opts);
    await waitForCleanFile(opts, up.fileId);
    return callRoute(
      practiceAnswer,
      { params: { sessionId }, body: { fileId: up.fileId, durationMs: audio.durationMs } },
      opts,
    );
  });
}

export function loadSession(
  deps: SupportApiDeps,
  sessionId: string,
): Promise<Outcome<PracticeSessionView>> {
  return call(deps, (opts) => callRoute(practiceGet, { params: { sessionId } }, opts));
}

export function submitText(
  deps: SupportApiDeps,
  sessionId: string,
  text: string,
): Promise<Outcome<PracticeSessionView>> {
  return call(deps, (opts) =>
    callRoute(practiceAnswer, { params: { sessionId }, body: { text } }, opts),
  );
}

export function deleteSession(deps: SupportApiDeps, sessionId: string): Promise<Outcome<true>> {
  return call(
    deps,
    async (opts) => (await callRoute(practiceDelete, { params: { sessionId } }, opts)).ok,
  );
}
