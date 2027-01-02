/**
 * The landing page chat's form and state (T-867): what a form post means, and what the page shows
 * after an answer. Pure code, so each way of answering (message, tap, skip, remove, widening, pay
 * question, clear) is tested without a server. Everything a post carries is checked again here and by
 * the API; a made-up value changes only the visitor's own facts.
 */
import {
  FactKey,
  WideningKind,
  MAX_START_MESSAGE_CHARS,
  START_NOTICE,
  StartFactValues,
  StartPayBasis,
  type StartAnswer,
  type StartFactsInput,
  type StartMessageInput,
} from '@autopilot/contracts';
import { startView, type StartView } from '@autopilot/app-client/start';

export type Turn = { readonly who: 'you' | 'bot'; readonly text: string };

/** What the client component renders; everything in it is plain data. */
export interface ChatState {
  readonly answer: StartAnswer;
  readonly view: StartView;
  readonly turns: readonly Turn[];
  readonly failure: 'unavailable' | 'busy' | null;
}

export type Request =
  | { readonly kind: 'message'; readonly body: StartMessageInput }
  | { readonly kind: 'facts'; readonly body: StartFactsInput }
  | { readonly kind: 'clear' };

const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};

const asJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
};

const shownOf = (form: FormData): { fits: number } | undefined => {
  const n = Number(text(form, 'shown'));
  return text(form, 'shown') !== '' && Number.isInteger(n) && n >= 0 && n <= 10_000
    ? { fits: n }
    : undefined;
};

/** "Use a form instead": the three boxes are put into one short message and read the same way. */
function fromPlainForm(form: FormData): string {
  const work = text(form, 'plainWork').trim();
  const place = text(form, 'plainPlace').trim();
  const pay = text(form, 'plainPay').trim();
  return [work, place === '' ? '' : `in ${place}`, pay]
    .filter((p) => p !== '')
    .join(' ')
    .trim();
}

function messageOf(form: FormData): string {
  const typed = (text(form, 'example') || text(form, 'text')).trim();
  return typed === '' ? fromPlainForm(form) : typed;
}

/** One post, read into one request, or null when it asks nothing. */
export function readPost(form: FormData): Request | null {
  const base = { noticeVersion: START_NOTICE.version, shown: shownOf(form) };
  const intent = text(form, 'intent');
  if (intent === 'clear') return { kind: 'clear' };
  const facts = (more: Partial<StartFactsInput>): Request => ({
    kind: 'facts',
    body: { ...base, remove: [], skip: [], decline: [], set: {}, ...more },
  });
  const skip = FactKey.safeParse(text(form, 'skip'));
  if (skip.success) return facts({ skip: [skip.data] });
  const remove = FactKey.safeParse(text(form, 'remove'));
  if (remove.success) return facts({ remove: [remove.data] });
  const decline = WideningKind.safeParse(text(form, 'decline'));
  if (decline.success) return facts({ decline: [decline.data] });
  const tap = StartFactValues.safeParse(asJson(text(form, 'tap')));
  if (tap.success && Object.keys(tap.data).length > 0) return facts({ set: tap.data });
  const basis = StartPayBasis.safeParse(asJson(text(form, 'payBasis')));
  if (basis.success) return facts({ payBasis: basis.data });
  if (intent === 'recount') return facts({});
  const said = messageOf(form).slice(0, MAX_START_MESSAGE_CHARS);
  if (said === '') return null;
  return { kind: 'message', body: { ...base, text: said } };
}

const botTurns = (answer: StartAnswer): Turn[] =>
  answer.lines.map((l) => ({ who: 'bot' as const, text: l.text }));

/** The state after an answer. A page load starts with no turns; a post adds to what the page had. */
export function chatState(input: {
  readonly answer: StartAnswer;
  readonly previous?: readonly Turn[];
  readonly said?: string;
  readonly now?: Date;
}): ChatState {
  const you: Turn[] =
    input.said === undefined || input.said === '' ? [] : [{ who: 'you', text: input.said }];
  return {
    answer: input.answer,
    view: startView(input.answer, input.now ?? new Date()),
    turns: [...(input.previous ?? []), ...you, ...botTurns(input.answer)].slice(-40),
    failure: null,
  };
}

/** A failed call leaves what the page had and says so. */
export const failedState = (prev: ChatState, reason: 'unavailable' | 'busy'): ChatState => ({
  ...prev,
  failure: reason,
});
