/**
 * Speech to text port (T-602 design section 4). Batch only: `start` a job on an object that is
 * already in our bucket, `poll` until it finishes, then `cleanup` (provider job and output).
 * Job ids are `stt-<uuid>` and carry no user or session id, so nothing in a provider console or
 * CloudTrail names a person; the mapping lives only in practice_sessions.stt_job_id.
 */
import { randomUUID } from 'node:crypto';

export type AudioFormat = 'webm' | 'ogg' | 'mp3' | 'mp4' | 'wav' | 'flac';

export interface SttWord {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly confidence: number;
  readonly kind: 'word' | 'punct';
}

export type SttFailure = 'unknown_job' | 'provider_failed' | 'bad_audio';

export type SttPoll =
  | 'running'
  | { readonly words: readonly SttWord[]; readonly text: string }
  | { readonly failed: SttFailure };

export interface SttStart {
  readonly jobId: string;
  readonly object: { readonly bucket: string; readonly key: string };
  readonly format: AudioFormat;
}

export interface SpeechToText {
  readonly provider: 'aws-transcribe' | 'fake';
  start(job: SttStart): Promise<void>;
  poll(jobId: string): Promise<SttPoll>;
  /** Deletes the provider job and its output. Idempotent. */
  cleanup(jobId: string): Promise<void>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const JOB_ID = new RegExp(`^stt-(${UUID})$`);
const AUDIO_KEY = new RegExp(`^users/${UUID}/audio/${UUID}$`);

/**
 * Consent to AI data use (T-924 D4), the same shape as the gateway's port so one database-backed
 * implementation serves both. Amazon Transcribe is a third-party AI provider: `start` sends a
 * user's audio, so the adapter refuses unless this says the user granted at the current version.
 */
export interface SttConsentPort {
  isGranted(userId: string): Promise<boolean>;
}

/** The user has not allowed AI use at the current version: nothing was sent to the provider. */
export class SttConsentError extends Error {
  readonly code = 'consent_required' as const;
  constructor() {
    super('the user has not allowed AI use at the current version');
    this.name = 'SttConsentError';
  }
}

const AUDIO_KEY_USER = new RegExp(`^users/(${UUID})/audio/${UUID}$`);

/** The user id inside an audio object key, or null when the key is not one of ours. */
export const audioKeyUser = (key: string): string | null => AUDIO_KEY_USER.exec(key)?.[1] ?? null;

/** Throws `SttConsentError` unless the audio's owner granted. Called by `start`, after the input checks. */
export async function requireSttConsent(port: SttConsentPort, key: string): Promise<void> {
  const user = audioKeyUser(key);
  if (user === null) throw new SttInputError('audio object must be under users/<uuid>/audio/');
  if (!(await port.isGranted(user))) throw new SttConsentError();
}

export class SttInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SttInputError';
  }
}

/** A fresh random job id with no link to a user or session. */
export const newJobId = (): string => `stt-${randomUUID()}`;

/** The uuid inside a job id, or null when the id is not one of ours. */
export const jobUuid = (jobId: string): string | null => JOB_ID.exec(jobId)?.[1] ?? null;

/** `start` refuses anything but `users/<uuid>/audio/<uuid>` and a well formed job id. */
export function assertStartable(job: SttStart): string {
  const uuid = jobUuid(job.jobId);
  if (uuid === null) throw new SttInputError('job id must be stt-<uuid>');
  if (!AUDIO_KEY.test(job.object.key)) {
    throw new SttInputError('audio object must be under users/<uuid>/audio/');
  }
  return uuid;
}

/** The provider output key for a job: no user id, no session id. */
export const outputKeyFor = (uuid: string): string => `stt/${uuid}.json`;
