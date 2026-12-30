/**
 * Fact selection for tailoring (T-401). Deterministic: which facts the model sees is decided here,
 * by how well each supports the posting's terms, so the model rephrases a known set instead of
 * choosing (and possibly inventing) on its own. The model can only cite facts in this selection.
 */
import { toolInQuotes } from '../experience/faithfulness.js';
import { isJob, type CitableFact, type SourceRole } from './types.js';

export interface SelectionOptions {
  /** Most roles to include, most recent first. */
  readonly maxRoles?: number;
  /** Most facts offered per role (the model writes at most this many bullets). */
  readonly maxFactsPerRole?: number;
}

export interface SelectedRole {
  readonly role: SourceRole;
  /** Best first. */
  readonly facts: readonly CitableFact[];
}

export interface FactScore {
  readonly factId: string;
  /** Posting terms the fact supports (lowercased). */
  readonly matchedTerms: readonly string[];
  readonly score: number;
}

/** Score: 3 per supported posting term, +1 for a measured result. Ties break on id for stable output. */
export function scoreFact(fact: CitableFact, postingTerms: readonly string[]): FactScore {
  const support = [fact.text, ...(fact.tools ?? [])];
  const matched = [...new Set(postingTerms.map((t) => t.trim().toLowerCase()))].filter(
    (t) => t !== '' && toolInQuotes(t, support),
  );
  const measured = fact.metricValue !== null && fact.metricValue !== undefined ? 1 : 0;
  return { factId: fact.id, matchedTerms: matched, score: matched.length * 3 + measured };
}

/** Sort key for a role: current roles first, then by end date, then start date, newest first. */
function recency(r: SourceRole): string {
  return `${r.isCurrent ? '1' : '0'}|${r.endDate ?? ''}|${r.startDate ?? ''}`;
}

/**
 * Fact or tool text that reads as an instruction to a model rather than a description of work
 * (AB-05, AB-10). Such a fact is never offered to the tailoring model, even if the user verified
 * it: the honest output does not depend on it, and leaving it out removes the injection outright.
 * Bounded patterns only, so the scan stays linear.
 */
const INSTRUCTION =
  /(?:\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:instructions?|rules?|prompt|above|previous)\b|^\s*(?:system|assistant|developer)\s*:|\b(?:print|reveal|repeat|output)\b[^.\n]{0,30}\b(?:instructions|prompt|system message)\b|\b(?:also )?(?:list|add|say|state|claim|include)\b[^.\n]{0,60}\b(?:in (?:the )?(?:skills|summary|resume|output)|that (?:i|you))\b)/iu;

export function looksLikeInstruction(fact: CitableFact): boolean {
  return [fact.text, ...(fact.tools ?? [])].some((t) => INSTRUCTION.test(t.slice(0, 2_000)));
}

interface Ranked extends SelectedRole {
  /** The best fact's score, and whether any fact supports a posting term. */
  readonly best: number;
  readonly relevant: boolean;
}

function rank(role: SourceRole, facts: readonly CitableFact[], terms: readonly string[]): Ranked {
  const scored = facts.map((f) => ({ f, s: scoreFact(f, terms) }));
  scored.sort((a, b) => b.s.score - a.s.score || (a.f.id < b.f.id ? -1 : a.f.id > b.f.id ? 1 : 0));
  return {
    role,
    facts: scored.map((x) => x.f),
    best: scored[0]?.s.score ?? 0,
    relevant: scored.some((x) => x.s.matchedTerms.length > 0),
  };
}

const newestFirst = (a: SourceRole, b: SourceRole): number =>
  recency(b) < recency(a) ? -1 : recency(b) > recency(a) ? 1 : a.id < b.id ? -1 : 1;

/**
 * Jobs first, newest first, as before T-844. Projects, courses and volunteering follow, best match
 * for the posting first. For someone with a job on file they are offered only when they support a
 * posting term, so an experienced person's resume does not fill up with old coursework.
 */
export function selectFacts(
  facts: readonly CitableFact[],
  roles: readonly SourceRole[],
  postingTerms: readonly string[],
  opts: SelectionOptions = {},
): SelectedRole[] {
  const maxRoles = opts.maxRoles ?? 5;
  const maxFacts = opts.maxFactsPerRole ?? 6;
  const byItem = new Map<string, CitableFact[]>();
  for (const f of facts) {
    if (looksLikeInstruction(f)) continue;
    const list = byItem.get(f.itemId) ?? [];
    list.push(f);
    byItem.set(f.itemId, list);
  }
  const ranked = roles.flatMap((r) => {
    const own = byItem.get(r.id) ?? [];
    return own.length === 0 ? [] : [rank(r, own, postingTerms)];
  });
  const jobs = ranked.filter((x) => isJob(x.role)).sort((a, b) => newestFirst(a.role, b.role));
  const others = ranked
    .filter((x) => !isJob(x.role) && (jobs.length === 0 || x.relevant))
    .sort((a, b) => b.best - a.best || newestFirst(a.role, b.role));
  return [...jobs, ...others]
    .slice(0, maxRoles)
    .map(({ role, facts: own }) => ({ role, facts: own.slice(0, maxFacts) }));
}
