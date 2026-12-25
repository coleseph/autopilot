/**
 * Server-side calls for the answers screens (T-722). The calls live in
 * `@autopilot/app-client/answers`; web supplies its cookie transport through `call()`. Self-ID
 * answers are S3: a stored choice is read back by `revealSelfId` alone, which the API gates behind a
 * fresh step-up (the grant rides in the cookie passed here), and only as ids.
 */
import * as api from '@autopilot/app-client/answers';
import type { AnswerItem, SelfIdQuestion, VoiceProfileOut } from '@autopilot/app-client/answers';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { AnswerItem, SelfIdQuestion, VoiceProfileOut };

export function loadAnswers(deps: ApiDeps): Promise<Outcome<readonly AnswerItem[]>> {
  return api.loadAnswers((fn) => call(deps, fn));
}

export function saveAnswer(
  deps: ApiDeps,
  intentKey: string,
  value: string,
): Promise<Outcome<AnswerItem>> {
  return api.saveAnswer((fn) => call(deps, fn), intentKey, value);
}

export function loadSelfId(
  deps: ApiDeps,
): Promise<Outcome<{ questions: readonly SelfIdQuestion[]; complete: boolean }>> {
  return api.loadSelfId((fn) => call(deps, fn));
}

export function saveSelfId(
  deps: ApiDeps,
  intentKey: string,
  choices: readonly string[],
): Promise<Outcome<true>> {
  return api.saveSelfId((fn) => call(deps, fn), intentKey, choices);
}

/** The stored choice ids of one question. Needs a fresh step-up, otherwise `step_up_required`. */
export function revealSelfId(
  deps: ApiDeps,
  intentKey: string,
  stepUpCookie = '',
): Promise<Outcome<readonly string[]>> {
  return api.revealSelfId((fn) => call(deps, fn, stepUpCookie), intentKey);
}

export function loadVoice(deps: ApiDeps): Promise<Outcome<VoiceProfileOut>> {
  return api.loadVoice((fn) => call(deps, fn));
}

export function saveBannedPhrases(
  deps: ApiDeps,
  phrases: readonly string[],
): Promise<Outcome<VoiceProfileOut>> {
  return api.saveBannedPhrases((fn) => call(deps, fn), phrases);
}

export function saveSamples(
  deps: ApiDeps,
  samples: readonly string[],
): Promise<Outcome<VoiceProfileOut>> {
  return api.saveSamples((fn) => call(deps, fn), samples);
}

export function deleteSamples(deps: ApiDeps): Promise<Outcome<VoiceProfileOut>> {
  return api.deleteSamples((fn) => call(deps, fn));
}
