/**
 * STAR story checks (T-601 design §5.3). Pure. Every sentence of a story is a claim checked by the
 * T-401 validator against the facts it cites, which must all belong to the story's experience
 * item. The role's stored title and employer may be named (they are facts about the user's own
 * history), so they are supplied as an implicit citation that is never stored. A sentence with a
 * block issue is dropped; a story whose `action` is empty afterwards is dropped (AC 1: a kept story
 * always cites at least one fact).
 */
import { checkClaim, checkEntities, checkNumbers, type Add } from '../provenance/claims.js';
import { employmentWords } from '../provenance/employment.js';
import type {
  CitableFact,
  EvidenceKind,
  ProvenanceIssue,
  VoiceRules,
} from '../provenance/types.js';
import { isJob } from '../provenance/types.js';
import { isCompetency, type Competency } from './competencies.js';

export const STAR_PARTS = ['situation', 'task', 'action', 'result'] as const;
export type StarPart = (typeof STAR_PARTS)[number];

export interface StorySentence {
  readonly text: string;
  readonly factIds: readonly string[];
}

export interface DraftStory {
  readonly itemId: string;
  readonly title: string;
  readonly competencies: readonly string[];
  readonly situation: readonly StorySentence[];
  readonly task: readonly StorySentence[];
  readonly action: readonly StorySentence[];
  readonly result: readonly StorySentence[];
}

export interface StoryRole {
  readonly itemId: string;
  readonly title: string;
  readonly employer: string | null;
  /** Absent means a job (T-844). */
  readonly kind?: EvidenceKind | undefined;
}

export interface StoryCheckContext {
  /** Facts sent to the model, each with its experience item. */
  readonly facts: readonly CitableFact[];
  readonly roles: readonly StoryRole[];
  readonly postingTerms: readonly string[];
  readonly bannedPhrases: readonly string[];
  readonly voice?: VoiceRules | null;
}

export interface CheckedStory {
  readonly itemId: string;
  readonly title: string;
  readonly competencies: readonly Competency[];
  readonly situation: readonly StorySentence[];
  readonly task: readonly StorySentence[];
  readonly action: readonly StorySentence[];
  readonly result: readonly StorySentence[];
  /** Union of the kept sentences' fact ids, sorted. Never empty. */
  readonly factIds: readonly string[];
}

export interface StoryCheckResult {
  readonly stories: readonly CheckedStory[];
  /** Codes and paths only, never text (safe to log and to send back on a retry). */
  readonly issues: readonly ProvenanceIssue[];
  readonly droppedStories: number;
}

export const STORY_LIMITS = { titleChars: 80, stories: 12 } as const;

/** The entry's own title and place, as a fact a sentence may lean on. */
const roleFactOf = (role: StoryRole): CitableFact => ({
  id: `role:${role.itemId}`,
  itemId: role.itemId,
  text: [role.title, role.employer ?? ''].join(' ').trim(),
  kind: role.kind,
});

const blocks = (issues: readonly ProvenanceIssue[]): boolean =>
  issues.some((i) => i.severity === 'block');

/** The title is not a claim, but its numbers, names and posting terms must come from a kept fact. */
function checkTitle(
  title: string,
  support: string,
  path: string,
  terms: readonly string[],
  job: boolean,
): ProvenanceIssue[] {
  const issues: ProvenanceIssue[] = [];
  const add: Add = (code, severity, detail) => {
    issues.push(detail === undefined ? { code, severity, path } : { code, severity, path, detail });
  };
  const t = title.trim();
  if (t === '') add('empty', 'block');
  if (t.length > STORY_LIMITS.titleChars) add('too_long', 'block', String(t.length));
  checkNumbers(t, [], support, add);
  checkEntities(t, support, [], add);
  if (!job && employmentWords(t, support, []).length > 0)
    add('unsupported_claim', 'block', 'employment');
  const lowerSupport = support.toLowerCase();
  for (const term of terms)
    if (t.toLowerCase().includes(term.toLowerCase()) && !lowerSupport.includes(term.toLowerCase()))
      add('unsupported_term', 'block', 'term');
  return issues;
}

function checkStory(
  story: DraftStory,
  index: number,
  facts: ReadonlyMap<string, CitableFact>,
  ctx: StoryCheckContext,
  issues: ProvenanceIssue[],
): CheckedStory | null {
  const base = `stories[${String(index)}]`;
  const role = ctx.roles.find((r) => r.itemId === story.itemId);
  if (role === undefined) {
    issues.push({ code: 'unknown_role', severity: 'block', path: base });
    return null;
  }
  const roleFact = roleFactOf(role);
  const withRole = new Map(facts).set(roleFact.id, roleFact);
  const kept: Record<StarPart, StorySentence[]> = {
    situation: [],
    task: [],
    action: [],
    result: [],
  };
  for (const part of STAR_PARTS) {
    story[part].forEach((s, j) => {
      const path = `${base}.${part}[${String(j)}]`;
      if (s.factIds.length === 0) {
        issues.push({ code: 'uncited', severity: 'block', path });
        return;
      }
      const found = checkClaim({ text: s.text, factIds: [...s.factIds, roleFact.id] }, withRole, {
        path,
        itemId: story.itemId,
        postingTerms: ctx.postingTerms,
        bannedPhrases: ctx.bannedPhrases,
        voice: ctx.voice ?? null,
      });
      issues.push(...found);
      if (!blocks(found))
        kept[part].push({ text: s.text.trim(), factIds: [...new Set(s.factIds)] });
    });
  }
  if (kept.action.length === 0) {
    issues.push({ code: 'empty', severity: 'block', path: `${base}.action` });
    return null;
  }
  const factIds = [...new Set(STAR_PARTS.flatMap((p) => kept[p].flatMap((s) => s.factIds)))].sort();
  const support = [roleFact.text, ...factIds.map((id) => facts.get(id)?.text ?? '')].join('\n');
  const titleIssues = checkTitle(
    story.title,
    support,
    `${base}.title`,
    ctx.postingTerms,
    isJob(role),
  );
  issues.push(...titleIssues);
  const title = blocks(titleIssues)
    ? role.title.slice(0, STORY_LIMITS.titleChars)
    : story.title.trim();
  const competencies = [...new Set(story.competencies.filter(isCompetency))].slice(0, 3);
  return { itemId: story.itemId, title, competencies, ...kept, factIds };
}

/**
 * Checks every story and keeps what is supported. Stories beyond the limit, or that repeat an
 * earlier kept story's fact set for the same item, are dropped.
 */
export function checkStories(
  stories: readonly DraftStory[],
  ctx: StoryCheckContext,
): StoryCheckResult {
  const facts = new Map(ctx.facts.map((f) => [f.id, f]));
  const issues: ProvenanceIssue[] = [];
  const out: CheckedStory[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  stories.slice(0, STORY_LIMITS.stories).forEach((s, i) => {
    const checked = checkStory(s, i, facts, ctx, issues);
    const key = checked === null ? '' : `${checked.itemId}|${checked.factIds.join(',')}`;
    if (checked === null || seen.has(key)) {
      dropped += 1;
      return;
    }
    seen.add(key);
    out.push(checked);
  });
  dropped += Math.max(0, stories.length - STORY_LIMITS.stories);
  return { stories: out, issues, droppedStories: dropped };
}

/** Story text for display and mapping: the parts joined in STAR order. */
export function storyText(s: Pick<CheckedStory, StarPart>): string {
  return STAR_PARTS.flatMap((p) => s[p].map((x) => x.text)).join(' ');
}
