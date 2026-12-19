/**
 * Likely interview questions (T-601 design §4). Deterministic: reviewed interview packs (loaded by
 * packages/intents) plus fixed templates filled with a bounded term from the posting's
 * requirements, filtered by the stage the user chose. Posting text never becomes a question in its
 * own right, only a sanitised term inside our template (the injection boundary for this part).
 */
import { competenciesOf, postingCompetencies, type Competency } from './competencies.js';
import { byText } from './order.js';

export const STAGES = [
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'onsite',
  'unknown',
] as const;
export type Stage = (typeof STAGES)[number];
/** Stages a pack entry can name; `unknown` is a selection mode, not a pack stage. */
export type PackStage = Exclude<Stage, 'unknown'>;

export type QuestionKind = 'behavioral' | 'role' | 'motivation';

export interface InterviewPackQuestion {
  readonly id: string;
  readonly text: string;
  readonly kind: QuestionKind;
  readonly competencies: readonly Competency[];
  readonly stages: readonly PackStage[];
}

export interface InterviewPackAsk {
  readonly id: string;
  readonly text: string;
  readonly stages: readonly PackStage[];
}

export interface InterviewPack {
  /** Title-family key (T-201), or `_common` for the pack every family shares. */
  readonly family: string;
  readonly questions: readonly InterviewPackQuestion[];
  readonly asks: readonly InterviewPackAsk[];
}

export interface PrepRequirement {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly importance: number | null;
  readonly required: boolean;
}

export type QuestionOrigin =
  | { readonly type: 'pack'; readonly packQuestionId: string }
  | { readonly type: 'requirement'; readonly requirementId: string; readonly term: string };

export interface PrepQuestion {
  /** Stable key: `pack:<id>` or `req:<requirementId>`. The worker turns it into a UUIDv5. */
  readonly key: string;
  readonly text: string;
  readonly kind: QuestionKind;
  readonly competencies: readonly Competency[];
  readonly origin: QuestionOrigin;
}

export interface PrepAsk {
  readonly key: string;
  readonly text: string;
}

export const PREP_LIMITS = {
  packQuestions: 8,
  minBehavioral: 4,
  postingQuestions: 5,
  asks: 5,
  termChars: 40,
} as const;

const TEMPLATES: Readonly<Record<'skill' | 'experience', (term: string) => string>> = {
  skill: (t) => `Walk me through a project where you used ${t}. What would you do differently?`,
  experience: (t) => `Tell me about your experience with ${t}.`,
};

/**
 * A posting term safe to put inside a template: characters outside `[A-Za-z0-9 +#./-]` removed,
 * whitespace collapsed, at most 40 characters and 4 words. Null when nothing usable is left.
 */
export function templateTerm(raw: string): string | null {
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9 +#./-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > PREP_LIMITS.termChars) return null;
  if (cleaned.split(' ').length > 4) return null;
  if (!/[A-Za-z]/u.test(cleaned)) return null;
  return cleaned;
}

/** Strips a lead-in ("Experience with Kubernetes" -> "Kubernetes") before bounding the term. */
const LEAD_IN =
  /^(?:\d+\+?\s+years?\s+(?:of\s+)?)?(?:experience|proficiency|expertise|familiarity|knowledge)\s+(?:with|in|of|using)\s+/iu;

function termOf(r: PrepRequirement): string | null {
  return templateTerm(r.text.trim().replace(LEAD_IN, ''));
}

const stageMatches = (stages: readonly PackStage[], stage: Stage): boolean =>
  stage === 'unknown' || stages.includes(stage);

function overlap(a: readonly Competency[], b: readonly Competency[]): number {
  return a.filter((c) => b.includes(c)).length;
}

export interface SelectQuestionsInput {
  readonly common: InterviewPack;
  /** The job's title-family pack, when the job has a family with a pack. */
  readonly family: InterviewPack | null;
  readonly requirements: readonly PrepRequirement[];
  readonly stage: Stage;
}

export interface SelectedQuestions {
  readonly questions: readonly PrepQuestion[];
  readonly asks: readonly PrepAsk[];
  readonly postingCompetencies: readonly Competency[];
}

function rankPack(
  pool: readonly { q: InterviewPackQuestion; order: number }[],
  wanted: readonly Competency[],
): { q: InterviewPackQuestion; order: number }[] {
  return [...pool].sort(
    (a, b) =>
      overlap(b.q.competencies, wanted) - overlap(a.q.competencies, wanted) || a.order - b.order,
  );
}

function pickPack(
  input: SelectQuestionsInput,
  wanted: readonly Competency[],
): InterviewPackQuestion[] {
  const pool = [...(input.family?.questions ?? []), ...input.common.questions]
    .map((q, order) => ({ q, order }))
    .filter(({ q }) => stageMatches(q.stages, input.stage));
  const ranked = rankPack(pool, wanted);
  const behavioral = ranked.filter(({ q }) => q.kind === 'behavioral');
  const chosen = behavioral.slice(0, PREP_LIMITS.minBehavioral).map(({ q }) => q);
  for (const { q } of ranked) {
    if (chosen.length >= PREP_LIMITS.packQuestions) break;
    if (!chosen.includes(q)) chosen.push(q);
  }
  // Present in a stable reading order: family role questions, then the rest by rank.
  return chosen;
}

function postingQuestions(requirements: readonly PrepRequirement[]): PrepQuestion[] {
  const out: PrepQuestion[] = [];
  const seen = new Set<string>();
  const ranked = requirements
    .filter((r) => r.kind === 'skill' || r.kind === 'experience')
    .map((r) => ({ r }))
    .sort(
      (a, b) =>
        (b.r.importance ?? 0.5) - (a.r.importance ?? 0.5) ||
        Number(b.r.required) - Number(a.r.required) ||
        byText(a.r.text, b.r.text) ||
        byText(a.r.id, b.r.id),
    );
  for (const { r } of ranked) {
    if (out.length >= PREP_LIMITS.postingQuestions) break;
    const term = termOf(r);
    if (term === null || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    const kind = r.kind === 'skill' ? 'skill' : 'experience';
    out.push({
      key: `req:${r.id}`,
      text: TEMPLATES[kind](term),
      kind: 'role',
      competencies: [
        'technical_depth' as const,
        ...competenciesOf(r.text).filter((c) => c !== 'technical_depth'),
      ].slice(0, 3),
      origin: { type: 'requirement', requirementId: r.id, term },
    });
  }
  return out;
}

function pickAsks(input: SelectQuestionsInput): PrepAsk[] {
  return [...(input.family?.asks ?? []), ...input.common.asks]
    .filter((a) => stageMatches(a.stages, input.stage))
    .slice(0, PREP_LIMITS.asks)
    .map((a) => ({ key: `ask:${a.id}`, text: a.text }));
}

/** Fewer stage-matching entries than this and the stage filter is dropped (a thin stage for the family). */
export const STAGE_MIN = { questions: 4, asks: 2 } as const;

function effectiveStage(
  entries: readonly { readonly stages: readonly PackStage[] }[],
  stage: Stage,
  min: number,
): Stage {
  return entries.filter((e) => stageMatches(e.stages, stage)).length < min ? 'unknown' : stage;
}

/**
 * Selects the pack's questions and asks (design §4.3). Pure and deterministic. When the family has
 * too few entries for the chosen stage (a design role has no `technical` round of its own), the
 * stage filter is dropped for that part rather than returning an empty list.
 */
export function selectQuestions(input: SelectQuestionsInput): SelectedQuestions {
  const wanted = postingCompetencies(input.requirements);
  const allQuestions = [...(input.family?.questions ?? []), ...input.common.questions];
  const allAsks = [...(input.family?.asks ?? []), ...input.common.asks];
  const qInput = {
    ...input,
    stage: effectiveStage(allQuestions, input.stage, STAGE_MIN.questions),
  };
  const aInput = { ...input, stage: effectiveStage(allAsks, input.stage, STAGE_MIN.asks) };
  const pack = pickPack(qInput, wanted).map((q): PrepQuestion => ({
    key: `pack:${q.id}`,
    text: q.text,
    kind: q.kind,
    competencies: q.competencies,
    origin: { type: 'pack', packQuestionId: q.id },
  }));
  return {
    questions: [...pack, ...postingQuestions(input.requirements)],
    asks: pickAsks(aInput),
    postingCompetencies: wanted,
  };
}
