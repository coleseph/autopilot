/**
 * Server-side calls for introduction answers (T-846). The calls live in
 * `@autopilot/app-client/introduce`; web supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/introduce';
import type { IntroAnswersView, IntroRequestView, IntroVersionView } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadIntroAnswers(deps: SupportApiDeps): Promise<Outcome<IntroAnswersView>> {
  return api.loadIntroAnswers((fn) => call(deps, fn));
}

export function requestIntroAnswer(
  deps: SupportApiDeps,
  body: Parameters<typeof api.requestIntroAnswer>[1],
): Promise<Outcome<IntroRequestView>> {
  return api.requestIntroAnswer((fn) => call(deps, fn), body);
}

export function editIntroAnswer(
  deps: SupportApiDeps,
  versionId: string,
  text: string,
): Promise<Outcome<IntroVersionView>> {
  return api.editIntroAnswer((fn) => call(deps, fn), versionId, text);
}

export function deleteIntroAnswer(deps: SupportApiDeps, versionId: string): Promise<Outcome<true>> {
  return api.deleteIntroAnswer((fn) => call(deps, fn), versionId);
}

export function dismissIntroRequest(
  deps: SupportApiDeps,
  requestId: string,
): Promise<Outcome<true>> {
  return api.dismissIntroRequest((fn) => call(deps, fn), requestId);
}
