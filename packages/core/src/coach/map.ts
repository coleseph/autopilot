/**
 * Story-to-question map and gaps to prepare (T-601 design §6). Pure and deterministic: overlap of
 * competencies and words decides which stories answer which question; requirement coverage uses the
 * same `meetsRequirement` as fit scoring (T-309), so the pack and the match explanation agree.
 */
import { meetsRequirement, skillTokens } from '../scoring/components.js';
import type { RequirementKind } from '../scoring/types.js';
import type { Competency } from './competencies.js';
import { byText } from './order.js';
import type { PrepQuestion, PrepRequirement } from './questions.js';

export interface StoryForMap {
  readonly id: string;
  readonly title: string;
  readonly competencies: readonly Competency[];
  /** Story text (all parts joined) for word overlap. */
  readonly text: string;
  readonly hasResult: boolean;
}

export const MAP_LIMITS = {
  storiesPerQuestion: 2,
  questionsPerStory: 4,
  minScore: 2,
  gaps: 8,
} as const;

/** Words too common to say anything about a match. */
const STOP = new Set(
  'a an and are as at be by did do for from had has have how i in is it me of on or that the this to was we were what when where which who why with you your tell time about describe give example walk through would'.split(
    ' ',
  ),
);

/** Ties never follow input order (rows inserted together carry ids in no useful order). */
const storyOrder = (a: StoryForMap, b: StoryForMap): number =>
  byText(a.title, b.title) || byText(a.id, b.id);

function contentWords(text: string): Set<string> {
  return new Set(skillTokens(text).filter((w) => w.length > 2 && !STOP.has(w)));
}

export function mapScore(story: StoryForMap, question: PrepQuestion): number {
  const comp = story.competencies.filter((c) => question.competencies.includes(c)).length;
  const qWords = contentWords(question.text);
  let words = 0;
  for (const w of contentWords(`${story.title} ${story.text}`)) if (qWords.has(w)) words += 1;
  return 2 * comp + words;
}

/**
 * For each question key, its best stories (score ≥ 2, at most 2). A story answers at most 4
 * questions; questions are served in order, so earlier (higher-ranked) questions win ties. Equal
 * scores go by title, then id, so the map never depends on the order stories were loaded in.
 */
export function mapStories(
  questions: readonly PrepQuestion[],
  stories: readonly StoryForMap[],
): Record<string, string[]> {
  const used = new Map<string, number>();
  const out: Record<string, string[]> = {};
  for (const q of questions) {
    const ranked = stories
      .map((s) => ({ s, score: mapScore(s, q) }))
      .filter((x) => x.score >= MAP_LIMITS.minScore)
      .sort((a, b) => b.score - a.score || storyOrder(a.s, b.s));
    const picked: string[] = [];
    for (const { s } of ranked) {
      if (picked.length >= MAP_LIMITS.storiesPerQuestion) break;
      if ((used.get(s.id) ?? 0) >= MAP_LIMITS.questionsPerStory) continue;
      picked.push(s.id);
      used.set(s.id, (used.get(s.id) ?? 0) + 1);
    }
    out[q.key] = picked;
  }
  return out;
}

export type PrepGap =
  | { readonly kind: 'requirement_unmet'; readonly requirementId: string; readonly term: string }
  | { readonly kind: 'question_unanswered'; readonly questionKey: string }
  | { readonly kind: 'no_result'; readonly storyId: string }
  | { readonly kind: 'no_citable_facts' };

export interface GapsInput {
  readonly questions: readonly PrepQuestion[];
  readonly map: Readonly<Record<string, readonly string[]>>;
  readonly requirements: readonly (PrepRequirement & { readonly years: number | null })[];
  /** Skill names and fact tools from the user's verified bank (as SeekerFacts.skills). */
  readonly skills: readonly string[];
  readonly yearsExperience: number | null;
  readonly stories: readonly StoryForMap[];
  readonly hasCitableFacts: boolean;
}

const GAP_KINDS = new Set<string>(['skill', 'experience']);

/** Gaps to prepare, most important first, at most 8 (design §6). */
export function gapsFor(input: GapsInput): PrepGap[] {
  if (!input.hasCitableFacts) return [{ kind: 'no_citable_facts' }];
  const skills = input.skills.map((s) => skillTokens(s)).filter((t) => t.length > 0);
  const unmet = input.requirements
    .filter((r) => r.required && GAP_KINDS.has(r.kind))
    .filter(
      (r) =>
        meetsRequirement(
          { kind: r.kind as RequirementKind, text: r.text, required: r.required, years: r.years },
          skills,
          input.yearsExperience,
        ) === false,
    )
    .sort(
      (a, b) =>
        (b.importance ?? 0.5) - (a.importance ?? 0.5) ||
        byText(a.text, b.text) ||
        byText(a.id, b.id),
    )
    .map((r): PrepGap => ({
      kind: 'requirement_unmet',
      requirementId: r.id,
      term: r.text.slice(0, 80),
    }));
  const unanswered = input.questions
    .filter((q) => q.kind === 'behavioral' && (input.map[q.key] ?? []).length === 0)
    .map((q): PrepGap => ({ kind: 'question_unanswered', questionKey: q.key }));
  const noResult = [...input.stories]
    .sort(storyOrder)
    .filter((s) => !s.hasResult)
    .map((s): PrepGap => ({ kind: 'no_result', storyId: s.id }));
  return [...unmet, ...unanswered, ...noResult].slice(0, MAP_LIMITS.gaps);
}
