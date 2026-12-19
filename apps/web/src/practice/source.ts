/**
 * Where the practice screens get and change their data (T-602 part 4). Production calls the API
 * with the visitor's own cookies. Browser tests register a fixture source (instrumentation.ts).
 * When the API cannot be reached the page shows an error state, never invented data.
 */
import type { PracticeSessionView, VoiceStatus } from '@autopilot/contracts';
import { cookies } from 'next/headers';
import {
  createSession,
  deleteSession,
  loadQueue,
  loadSession,
  loadVoiceStatus,
  setVoiceConsent,
  submitText,
  submitVoice,
  type VoiceAnswer,
  type QueueItems,
} from '../lib/practice-api.js';
import type { Outcome, SupportApiDeps } from '../lib/support-api.js';

export interface PracticeSource {
  queue(): Promise<Outcome<QueueItems>>;
  create(questionKey: string, mode?: 'text' | 'voice'): Promise<Outcome<PracticeSessionView>>;
  voiceStatus(): Promise<Outcome<VoiceStatus>>;
  setConsent(granted: boolean): Promise<Outcome<VoiceStatus>>;
  answerVoice(sessionId: string, audio: VoiceAnswer): Promise<Outcome<PracticeSessionView>>;
  get(sessionId: string): Promise<Outcome<PracticeSessionView>>;
  answer(sessionId: string, text: string): Promise<Outcome<PracticeSessionView>>;
  remove(sessionId: string): Promise<Outcome<true>>;
}

const KEY = Symbol.for('autopilot.web.practiceSource');
type Holder = { [KEY]?: PracticeSource };

export function registerPracticeSource(source: PracticeSource): void {
  (globalThis as Holder)[KEY] = source;
}

async function deps(): Promise<SupportApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

const apiSource: PracticeSource = {
  queue: async () => loadQueue(await deps()),
  create: async (key, mode) => createSession(await deps(), key, mode),
  voiceStatus: async () => loadVoiceStatus(await deps()),
  setConsent: async (granted) => setVoiceConsent(await deps(), granted),
  answerVoice: async (id, audio) => submitVoice(await deps(), id, audio),
  get: async (id) => loadSession(await deps(), id),
  answer: async (id, text) => submitText(await deps(), id, text),
  remove: async (id) => deleteSession(await deps(), id),
};

export function getPracticeSource(): PracticeSource {
  return (globalThis as Holder)[KEY] ?? apiSource;
}
