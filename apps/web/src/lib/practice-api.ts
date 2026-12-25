/**
 * Server-side calls for interview practice (T-602 part 4). The calls live in
 * `@autopilot/app-client/practice`; web supplies its cookie transport through `call()` and the
 * signed-URL PUT, so the browser never talks to storage or holds a signed URL.
 */
import * as api from '@autopilot/app-client/practice';
import type { PracticeSessionView, VoiceStatus } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export { audioType, type QueueItems, type VoiceAnswer } from '@autopilot/app-client/practice';

export function loadQueue(deps: SupportApiDeps) {
  return api.loadQueue((fn) => call(deps, fn));
}

export function createSession(
  deps: SupportApiDeps,
  questionKey: string,
  mode: 'text' | 'voice' = 'text',
): Promise<Outcome<PracticeSessionView>> {
  return api.createSession((fn) => call(deps, fn), questionKey, mode);
}

export function loadVoiceStatus(deps: SupportApiDeps): Promise<Outcome<VoiceStatus>> {
  return api.loadVoiceStatus((fn) => call(deps, fn));
}

export function setVoiceConsent(
  deps: SupportApiDeps,
  granted: boolean,
): Promise<Outcome<VoiceStatus>> {
  return api.setVoiceConsent((fn) => call(deps, fn), granted);
}

export function submitVoice(
  deps: SupportApiDeps,
  sessionId: string,
  audio: api.VoiceAnswer,
): Promise<Outcome<PracticeSessionView>> {
  return api.submitVoice((fn) => call(deps, fn), sessionId, audio, {
    put: async (up, bytes) =>
      (
        await (deps.fetch ?? fetch)(up.uploadUrl, {
          method: 'PUT',
          headers: up.uploadHeaders,
          body: bytes as unknown as BodyInit,
        })
      ).ok,
    clock: { now: Date.now, sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)) },
  });
}

export function loadSession(
  deps: SupportApiDeps,
  sessionId: string,
): Promise<Outcome<PracticeSessionView>> {
  return api.loadSession((fn) => call(deps, fn), sessionId);
}

export function submitText(
  deps: SupportApiDeps,
  sessionId: string,
  text: string,
): Promise<Outcome<PracticeSessionView>> {
  return api.submitText((fn) => call(deps, fn), sessionId, text);
}

export function deleteSession(deps: SupportApiDeps, sessionId: string): Promise<Outcome<true>> {
  return api.deleteSession((fn) => call(deps, fn), sessionId);
}
