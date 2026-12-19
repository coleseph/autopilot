/**
 * Server-side calls for interview practice (T-602 part 4). Every call goes through the API with
 * the visitor's own cookies and CSRF token; the API decides ownership, consent and the daily cap.
 */
import {
  callRoute,
  practiceAnswer,
  practiceCreate,
  practiceDelete,
  practiceGet,
  practiceQueue,
  type PracticeSessionView,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type QueueItems = Awaited<ReturnType<typeof loadQueue>> extends Outcome<infer T> ? T : never;

export function loadQueue(deps: SupportApiDeps) {
  return call(deps, async (opts) => (await callRoute(practiceQueue, undefined, opts)).items);
}

export function createSession(
  deps: SupportApiDeps,
  questionKey: string,
): Promise<Outcome<PracticeSessionView>> {
  return call(deps, (opts) =>
    callRoute(practiceCreate, { body: { questionKey, mode: 'text' } }, opts),
  );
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
