/**
 * Server-side calls for the answers screens (T-722): the answers bank, the self-ID section and the
 * voice settings. Every call goes through the API with the visitor's own cookies and CSRF token.
 * Self-ID answers are S3: the list screen only ever sees "answered or not"; a stored choice is read
 * back by `revealSelfId` alone, which the API gates behind a fresh step-up, and only as labels.
 */
import {
  callRoute,
  answersList,
  answersPut,
  selfIdGet,
  selfIdPut,
  selfIdStatus,
  voiceBannedPut,
  voiceGet,
  voiceSamplesDelete,
  voiceSamplesPut,
  type AnswerItem,
  type VoiceProfileOut,
} from '@autopilot/contracts';
import { LIST_PAGE_SIZE } from './page-size.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { AnswerItem, VoiceProfileOut };

export interface SelfIdQuestion {
  readonly intentKey: string;
  readonly label: string;
  readonly explanation: string;
  readonly multi: boolean;
  readonly required: boolean;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly answered: boolean;
}

/** Up to five pages of answers; the bank is small and the API caps a page. */
const MAX_PAGES = 5;

export function loadAnswers(deps: ApiDeps): Promise<Outcome<readonly AnswerItem[]>> {
  return call(deps, async (opts) => {
    const out: AnswerItem[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await callRoute(
        answersList,
        { query: { limit: LIST_PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) } },
        opts,
      );
      out.push(...page.items);
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return out;
  });
}

export function saveAnswer(
  deps: ApiDeps,
  intentKey: string,
  value: string,
): Promise<Outcome<AnswerItem>> {
  return call(deps, (opts) =>
    callRoute(answersPut, { params: { intentKey }, body: { value } }, opts),
  );
}

export function loadSelfId(
  deps: ApiDeps,
): Promise<Outcome<{ questions: readonly SelfIdQuestion[]; complete: boolean }>> {
  return call(deps, (opts) => callRoute(selfIdStatus, undefined, opts));
}

export function saveSelfId(
  deps: ApiDeps,
  intentKey: string,
  choices: readonly string[],
): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(selfIdPut, { params: { intentKey }, body: { choices: [...choices] } }, opts);
    return true as const;
  });
}

/** The stored choice ids of one question. Needs a fresh step-up, otherwise `step_up_required`. */
export function revealSelfId(
  deps: ApiDeps,
  intentKey: string,
  stepUpCookie = '',
): Promise<Outcome<readonly string[]>> {
  return call(
    deps,
    async (opts) => (await callRoute(selfIdGet, { params: { intentKey } }, opts)).choices,
    stepUpCookie,
  );
}

export function loadVoice(deps: ApiDeps): Promise<Outcome<VoiceProfileOut>> {
  return call(deps, (opts) => callRoute(voiceGet, undefined, opts));
}

export function saveBannedPhrases(
  deps: ApiDeps,
  phrases: readonly string[],
): Promise<Outcome<VoiceProfileOut>> {
  return call(deps, (opts) => callRoute(voiceBannedPut, { body: { phrases: [...phrases] } }, opts));
}

export function saveSamples(
  deps: ApiDeps,
  samples: readonly string[],
): Promise<Outcome<VoiceProfileOut>> {
  return call(deps, (opts) =>
    callRoute(voiceSamplesPut, { body: { samples: [...samples] } }, opts),
  );
}

export function deleteSamples(deps: ApiDeps): Promise<Outcome<VoiceProfileOut>> {
  return call(deps, (opts) => callRoute(voiceSamplesDelete, undefined, opts));
}
