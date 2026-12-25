/**
 * Calls for the answers screens (T-722): the answers bank, the self-ID section and the voice
 * settings, moved from apps/web/src/lib/answers-api.ts (T-905). Self-ID answers are S3: the list
 * screen only ever sees "answered or not"; a stored choice is read back by `revealSelfId` alone,
 * which the API gates behind a fresh step-up carried in the caller's `Call`, and only as ids. No
 * self-ID value is cached, logged or put in a fixture here.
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
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { LIST_PAGE_SIZE } from '../page-size.js';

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

export function loadAnswers(call: Call): Promise<Outcome<readonly AnswerItem[]>> {
  return call(async (opts) => {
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
  call: Call,
  intentKey: string,
  value: string,
): Promise<Outcome<AnswerItem>> {
  return call((opts) => callRoute(answersPut, { params: { intentKey }, body: { value } }, opts));
}

export function loadSelfId(
  call: Call,
): Promise<Outcome<{ questions: readonly SelfIdQuestion[]; complete: boolean }>> {
  return call((opts) => callRoute(selfIdStatus, undefined, opts));
}

export function saveSelfId(
  call: Call,
  intentKey: string,
  choices: readonly string[],
): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(selfIdPut, { params: { intentKey }, body: { choices: [...choices] } }, opts);
    return true as const;
  });
}

/** The stored choice ids of one question. Needs a fresh step-up, otherwise `step_up_required`. */
export function revealSelfId(call: Call, intentKey: string): Promise<Outcome<readonly string[]>> {
  return call(
    async (opts) => (await callRoute(selfIdGet, { params: { intentKey } }, opts)).choices,
  );
}

export function loadVoice(call: Call): Promise<Outcome<VoiceProfileOut>> {
  return call((opts) => callRoute(voiceGet, undefined, opts));
}

export function saveBannedPhrases(
  call: Call,
  phrases: readonly string[],
): Promise<Outcome<VoiceProfileOut>> {
  return call((opts) => callRoute(voiceBannedPut, { body: { phrases: [...phrases] } }, opts));
}

export function saveSamples(
  call: Call,
  samples: readonly string[],
): Promise<Outcome<VoiceProfileOut>> {
  return call((opts) => callRoute(voiceSamplesPut, { body: { samples: [...samples] } }, opts));
}

export function deleteSamples(call: Call): Promise<Outcome<VoiceProfileOut>> {
  return call((opts) => callRoute(voiceSamplesDelete, undefined, opts));
}
