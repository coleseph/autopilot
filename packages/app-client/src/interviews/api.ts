/**
 * Calls for the interview queue (T-506) and the prep pack (T-601). The API decides ownership; a
 * rebuild that hits the daily limit, or an item with no application, comes back as an outcome
 * value, not an error.
 */
import {
  ApiError,
  callRoute,
  interviewsDismiss,
  interviewsKind,
  interviewsLink,
  interviewsList,
  interviewsPrepPack,
  interviewsPrepPackRegenerate,
  interviewsSchedule,
  interviewsThankYou,
  storiesEdit,
  storiesHide,
  type InterviewItem,
  type PrepPack,
  type PrepStory,
  type InterviewKind,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export function loadInterviews(call: Call): Promise<Outcome<readonly InterviewItem[]>> {
  return call(async (opts) => (await callRoute(interviewsList, undefined, opts)).items);
}

export function scheduleInterview(
  call: Call,
  itemId: string,
  scheduledAt: string,
): Promise<Outcome<string>> {
  return call(
    async (opts) =>
      (await callRoute(interviewsSchedule, { params: { itemId }, body: { scheduledAt } }, opts))
        .status,
  );
}

/** T-847: says which application an interview is for; its prep pack starts within a minute. */
export function linkInterview(
  call: Call,
  itemId: string,
  applicationId: string,
): Promise<Outcome<string>> {
  return call(
    async (opts) =>
      (await callRoute(interviewsLink, { params: { itemId }, body: { applicationId } }, opts))
        .status,
  );
}

/** T-845: the person says what kind of interview this is (the suggestion can be wrong). */
export function setInterviewKind(
  call: Call,
  itemId: string,
  kind: InterviewKind,
): Promise<Outcome<string>> {
  return call(
    async (opts) =>
      (await callRoute(interviewsKind, { params: { itemId }, body: { kind } }, opts)).status,
  );
}

export function thankYouSent(call: Call, itemId: string): Promise<Outcome<string>> {
  return call(
    async (opts) => (await callRoute(interviewsThankYou, { params: { itemId } }, opts)).status,
  );
}

export function dismissInterview(call: Call, itemId: string): Promise<Outcome<string>> {
  return call(
    async (opts) => (await callRoute(interviewsDismiss, { params: { itemId } }, opts)).status,
  );
}

export function loadPrepPack(call: Call, itemId: string): Promise<Outcome<PrepPack>> {
  return call((opts) => callRoute(interviewsPrepPack, { params: { itemId } }, opts));
}

export type RegenerateResult = 'building' | 'limited' | 'needs_link';

export function regeneratePrepPack(
  call: Call,
  itemId: string,
  stage: PrepPack['stage'],
): Promise<Outcome<RegenerateResult>> {
  return call(async (opts) => {
    try {
      return (
        await callRoute(interviewsPrepPackRegenerate, { params: { itemId }, body: { stage } }, opts)
      ).status;
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'rate_limited') return 'limited';
      if (err instanceof ApiError && err.body.error.code === 'conflict') return 'needs_link';
      throw err;
    }
  });
}

export type StoryEditBody = Partial<
  Pick<PrepStory, 'title' | 'situation' | 'task' | 'action' | 'result'>
>;

export function editStory(
  call: Call,
  storyId: string,
  body: StoryEditBody,
): Promise<Outcome<PrepStory>> {
  return call((opts) => callRoute(storiesEdit, { params: { storyId }, body }, opts));
}

export function hideStory(call: Call, storyId: string): Promise<Outcome<true>> {
  return call(async (opts) => (await callRoute(storiesHide, { params: { storyId } }, opts)).hidden);
}
