/**
 * Fact selection for tailoring (T-401). Deterministic: which facts the model sees is decided here,
 * by how well each supports the posting's terms, so the model rephrases a known set instead of
 * choosing (and possibly inventing) on its own. The model can only cite facts in this selection.
 */
import { toolInQuotes } from '../experience/faithfulness.js';
import type { CitableFact, SourceRole } from './types.js';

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
    const list = byItem.get(f.itemId) ?? [];
    list.push(f);
    byItem.set(f.itemId, list);
  }
  const ordered = [...roles]
    .filter((r) => (byItem.get(r.id)?.length ?? 0) > 0)
    .sort((a, b) =>
      recency(b) < recency(a) ? -1 : recency(b) > recency(a) ? 1 : a.id < b.id ? -1 : 1,
    )
    .slice(0, maxRoles);
  return ordered.map((role) => {
    const scored = (byItem.get(role.id) ?? []).map((f) => ({
      f,
      s: scoreFact(f, postingTerms).score,
    }));
    scored.sort((a, b) => b.s - a.s || (a.f.id < b.f.id ? -1 : a.f.id > b.f.id ? 1 : 0));
    return { role, facts: scored.slice(0, maxFacts).map((x) => x.f) };
  });
}
