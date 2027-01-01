/**
 * Server-side calls for the interview queue (T-506). The calls live in
 * `@autopilot/app-client/interviews`; web supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/interviews';
import type { InterviewItem, InterviewKind } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadInterviews(deps: SupportApiDeps): Promise<Outcome<readonly InterviewItem[]>> {
  return api.loadInterviews((fn) => call(deps, fn));
}

export function scheduleInterview(
  deps: SupportApiDeps,
  itemId: string,
  scheduledAt: string,
): Promise<Outcome<string>> {
  return api.scheduleInterview((fn) => call(deps, fn), itemId, scheduledAt);
}

export function thankYouSent(deps: SupportApiDeps, itemId: string): Promise<Outcome<string>> {
  return api.thankYouSent((fn) => call(deps, fn), itemId);
}

export function dismissInterview(deps: SupportApiDeps, itemId: string): Promise<Outcome<string>> {
  return api.dismissInterview((fn) => call(deps, fn), itemId);
}

export function linkInterviewItem(
  deps: SupportApiDeps,
  itemId: string,
  applicationId: string,
): Promise<Outcome<string>> {
  return api.linkInterview((fn) => call(deps, fn), itemId, applicationId);
}

export function setInterviewKindOf(
  deps: SupportApiDeps,
  itemId: string,
  kind: InterviewKind,
): Promise<Outcome<string>> {
  return api.setInterviewKind((fn) => call(deps, fn), itemId, kind);
}
