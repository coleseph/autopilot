/**
 * The plan of a full practice interview (T-848 design D2). Pure: the same input and the same seed
 * give the same plan, and nothing here calls a model. The numbers bound everything that costs money:
 * the main questions, the follow-ups and the turns of a 15, 30 or 45 minute session.
 *
 * No function takes the text of a question from the person: the candidates come from the packs, and
 * a live interview question can never enter a plan (T-845 AC 3).
 */
import type { InterviewKind } from '../kinds.js';
import type { QuestionKind } from '../questions.js';

export const MOCK_MINUTES = [15, 30, 45] as const;
export type MockMinutes = (typeof MOCK_MINUTES)[number];

export interface MockLimit {
  /** Main questions. */
  readonly questions: number;
  /** Follow-ups in the whole session. */
  readonly followUps: number;
  /** Main questions plus follow-ups: the most turns of the session. */
  readonly turns: number;
}

export const MOCK_LIMITS: Readonly<Record<MockMinutes, MockLimit>> = {
  15: { questions: 3, followUps: 2, turns: 5 },
  30: { questions: 6, followUps: 4, turns: 10 },
  45: { questions: 8, followUps: 6, turns: 14 },
};

/** At most two follow-ups for one main question. */
export const MAX_FOLLOW_UPS_PER_QUESTION = 2;
/** None for the last question when less than this many seconds are left. */
export const LAST_QUESTION_FOLLOW_UP_SECONDS = 120;

export interface MockCandidate {
  /** The question key of T-602 (`pack:…`, `req:…`, `common:…`). */
  readonly key: string;
  readonly kind: QuestionKind;
  /** The practice schedule says it is due. */
  readonly due: boolean;
  /** The person has answered it before. */
  readonly practised: boolean;
}

/** Kinds that have no interview to practise here; the page says why and never answers for the person. */
export const NO_MOCK_KINDS: readonly InterviewKind[] = ['online_assessment', 'take_home'];
/** Kinds with no follow-ups, because the real ones have none. */
export const NO_FOLLOW_UP_KINDS: readonly InterviewKind[] = ['one_way_video'];
/** Kinds built on prompts the person talks through (D4), planned apart from the question list. */
export const PROMPT_KINDS: readonly InterviewKind[] = ['coding', 'system_design', 'case'];

export type MockPlanRefusal = 'no_mock_for_kind' | 'prompt_round' | 'too_few_questions';

export interface MockPlan {
  readonly minutes: MockMinutes;
  readonly keys: readonly string[];
  readonly followUpsPerQuestion: number;
  readonly followUps: number;
  readonly turns: number;
}

/** FNV-1a: a small, stable hash, so the order does not depend on the platform. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const byHash = (seed: string) => (a: MockCandidate, b: MockCandidate) =>
  hash(`${seed}:${a.key}`) - hash(`${seed}:${b.key}`) ||
  (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

const tierOf = (c: MockCandidate): number => (c.due ? 0 : c.practised ? 2 : 1);

/** Due first, then never practised, then the others; the seed breaks ties the same way every time. */
function orderPool(candidates: readonly MockCandidate[], seed: string): MockCandidate[] {
  const seen = new Set<string>();
  const pool = candidates.filter((c) => !seen.has(c.key) && seen.add(c.key));
  return pool.sort((a, b) => tierOf(a) - tierOf(b) || byHash(seed)(a, b));
}

/** The opening question, then the rest so that no kind is taken again while another is unused. */
function chooseMix(ordered: readonly MockCandidate[], count: number): MockCandidate[] {
  const first = ordered.find((c) => c.kind === 'motivation') ?? ordered[0];
  if (first === undefined) return [];
  const chosen: MockCandidate[] = [first];
  const rest = ordered.filter((c) => c.key !== first.key);
  while (chosen.length < count && rest.length > 0) {
    const used = (k: QuestionKind): number => chosen.filter((c) => c.kind === k).length;
    const least = Math.min(...rest.map((c) => used(c.kind)));
    const next = rest.find((c) => used(c.kind) === least) ?? rest[0];
    if (next === undefined) break;
    chosen.push(next);
    rest.splice(rest.indexOf(next), 1);
  }
  return chosen;
}

/** The refusal for a kind that has no question list to plan from, or null. */
function kindRefusal(kind: InterviewKind): MockPlanRefusal | null {
  if (NO_MOCK_KINDS.includes(kind)) return 'no_mock_for_kind';
  return PROMPT_KINDS.includes(kind) ? 'prompt_round' : null;
}

export function planMock(input: {
  readonly kind: InterviewKind;
  readonly minutes: MockMinutes;
  readonly candidates: readonly MockCandidate[];
  readonly seed: string;
}): MockPlan | MockPlanRefusal {
  const refusal = kindRefusal(input.kind);
  if (refusal !== null) return refusal;
  const limit = MOCK_LIMITS[input.minutes];
  const ordered = orderPool(input.candidates, input.seed);
  if (ordered.length < limit.questions) return 'too_few_questions';
  const chosen = chooseMix(ordered, limit.questions);
  const noFollow = NO_FOLLOW_UP_KINDS.includes(input.kind);
  return {
    minutes: input.minutes,
    keys: chosen.map((c) => c.key),
    followUpsPerQuestion: noFollow ? 0 : MAX_FOLLOW_UPS_PER_QUESTION,
    followUps: noFollow ? 0 : limit.followUps,
    turns: noFollow ? limit.questions : limit.turns,
  };
}

/**
 * Whether one more follow-up may be asked after the answer to main question `index` (0-based).
 * `used` counts the follow-ups already asked in the session and `usedHere` those for this question.
 */
export function followUpAllowed(
  plan: MockPlan,
  state: {
    readonly index: number;
    readonly used: number;
    readonly usedHere: number;
    readonly secondsLeft: number;
  },
): boolean {
  if (plan.followUps === 0) return false;
  if (state.used >= plan.followUps) return false;
  if (state.usedHere >= plan.followUpsPerQuestion) return false;
  const last = state.index === plan.keys.length - 1;
  if (last && state.secondsLeft < LAST_QUESTION_FOLLOW_UP_SECONDS) return false;
  return plan.keys.length + state.used < plan.turns;
}
