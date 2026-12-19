/**
 * Server-side calls for the interview queue (T-506). Like the needs-you queue, every call goes
 * through the API with the visitor's own cookies and CSRF token; the API decides ownership.
 */
import {
  callRoute,
  interviewsDismiss,
  interviewsList,
  interviewsSchedule,
  interviewsThankYou,
  type InterviewItem,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadInterviews(deps: SupportApiDeps): Promise<Outcome<readonly InterviewItem[]>> {
  return call(deps, async (opts) => (await callRoute(interviewsList, undefined, opts)).items);
}

export function scheduleInterview(
  deps: SupportApiDeps,
  itemId: string,
  scheduledAt: string,
): Promise<Outcome<string>> {
  return call(
    deps,
    async (opts) =>
      (await callRoute(interviewsSchedule, { params: { itemId }, body: { scheduledAt } }, opts))
        .status,
  );
}

export function thankYouSent(deps: SupportApiDeps, itemId: string): Promise<Outcome<string>> {
  return call(
    deps,
    async (opts) => (await callRoute(interviewsThankYou, { params: { itemId } }, opts)).status,
  );
}

export function dismissInterview(deps: SupportApiDeps, itemId: string): Promise<Outcome<string>> {
  return call(
    deps,
    async (opts) => (await callRoute(interviewsDismiss, { params: { itemId } }, opts)).status,
  );
}
