/**
 * Calls for introduction answers (T-846). Every call goes through the API, which decides
 * ownership, the S3 screen and the limits. A failure is a closed reason, never API text.
 */
import {
  callRoute,
  introAnswersDelete,
  introAnswersDismiss,
  introAnswersEdit,
  introAnswersList,
  introAnswersRequest,
  type IntroAnswerKind,
  type IntroAnswersView,
  type IntroRequestView,
  type IntroVersionView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export function loadIntroAnswers(call: Call): Promise<Outcome<IntroAnswersView>> {
  return call((opts) => callRoute(introAnswersList, undefined, opts));
}

export function requestIntroAnswer(
  call: Call,
  body: {
    readonly kind: IntroAnswerKind;
    readonly profileKey: string;
    readonly jobId?: string;
    readonly ownWords: readonly string[];
  },
): Promise<Outcome<IntroRequestView>> {
  return call((opts) =>
    callRoute(introAnswersRequest, { body: { ...body, ownWords: [...body.ownWords] } }, opts),
  );
}

export function editIntroAnswer(
  call: Call,
  versionId: string,
  text: string,
): Promise<Outcome<IntroVersionView>> {
  return call((opts) =>
    callRoute(introAnswersEdit, { params: { versionId }, body: { text } }, opts),
  );
}

export function deleteIntroAnswer(call: Call, versionId: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(introAnswersDelete, { params: { versionId } }, opts);
    return true as const;
  });
}

/** Removes a finished request (one that did not come out) from the list. */
export function dismissIntroRequest(call: Call, requestId: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(introAnswersDismiss, { params: { requestId } }, opts);
    return true as const;
  });
}
