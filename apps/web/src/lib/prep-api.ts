/**
 * Server-side calls for the interview prep pack (T-601). Every call goes through the API with the
 * visitor's own cookies and CSRF token; the API decides ownership. A rebuild that hits the daily
 * limit, or an item with no application, comes back as an outcome value, not an error.
 */
import {
  ApiError,
  callRoute,
  interviewsPrepPack,
  interviewsPrepPackRegenerate,
  storiesEdit,
  storiesHide,
  type PrepPack,
  type PrepStory,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadPrepPack(deps: SupportApiDeps, itemId: string): Promise<Outcome<PrepPack>> {
  return call(deps, (opts) => callRoute(interviewsPrepPack, { params: { itemId } }, opts));
}

export type RegenerateResult = 'building' | 'limited' | 'needs_link';

export function regeneratePrepPack(
  deps: SupportApiDeps,
  itemId: string,
  stage: PrepPack['stage'],
): Promise<Outcome<RegenerateResult>> {
  return call(deps, async (opts) => {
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
  deps: SupportApiDeps,
  storyId: string,
  body: StoryEditBody,
): Promise<Outcome<PrepStory>> {
  return call(deps, (opts) => callRoute(storiesEdit, { params: { storyId }, body }, opts));
}

export function hideStory(deps: SupportApiDeps, storyId: string): Promise<Outcome<true>> {
  return call(
    deps,
    async (opts) => (await callRoute(storiesHide, { params: { storyId } }, opts)).hidden,
  );
}
