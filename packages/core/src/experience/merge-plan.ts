/**
 * Merge and dedupe of a validated import into the user's experience bank (docs/design/T-203.md
 * section 8). Pure: the repository loads `existing`, applies the returned plan in one transaction.
 * A re-import never deletes anything and never overwrites what the user set or edited.
 */
import { experienceMatchKey, normalizeFactText, normalizeLoose } from './normalize.js';
import type { Span } from './locate.js';
import type { ValidatedImport, ValidDate, ValidFact, ValidRole } from './validate.js';

export interface ExistingItem {
  id: string;
  kind: string;
  origin: 'resume' | 'user';
  employer: string | null;
  title: string;
  matchKey: string | null;
  startDate: string | null;
  endDate: string | null;
  location: string | null;
  employmentType: string | null;
  isCurrent: boolean;
}
export interface ExistingFact {
  id: string;
  itemId: string | null;
  text: string;
  textHash: string | null;
  origin: 'resume' | 'user';
  userEditedAt: Date | null;
}
export interface ExistingBank {
  items: ExistingItem[];
  facts: ExistingFact[];
  skillNames: string[];
  projectNames: string[];
}

/** Either an existing item id or the index of an item this plan inserts. */
export type ItemRef = { existing: string } | { inserted: number };

export interface MergePlan {
  insertItems: (ValidRole & { matchKey: string })[];
  /** Fill-only updates: only fields that are null today. */
  fillItems: {
    id: string;
    set: Partial<Pick<ValidRole, 'employer' | 'location' | 'employmentType'>> & {
      start?: ValidDate;
      end?: ValidDate;
      header?: Span;
      isCurrent?: boolean;
    };
  }[];
  insertFacts: (ValidFact & { item: ItemRef; textHash: string })[];
  /** Existing, unedited resume facts re-anchored to the new import's text (span and source_import_id). */
  refreshFactSpans: { id: string; span: Span }[];
  insertSkills: { name: string }[];
  insertProjects: ValidatedImport['projects'];
  stats: { itemsMatched: number; itemsNew: number; factsMatched: number; factsNew: number };
}

const tokens = (s: string) =>
  new Set(
    normalizeLoose(s)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length > 0),
  );

export function jaccard(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (x.size === 0 && y.size === 0) return 1;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter += 1;
  return inter / (x.size + y.size - inter);
}

const months = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));

function overlaps(role: ValidRole, item: ExistingItem): boolean {
  if (!role.start || !item.startDate) return true;
  const rs = months(role.start.date);
  const re = role.end ? months(role.end.date) : Number.POSITIVE_INFINITY;
  const is = months(item.startDate);
  const ie = item.endDate ? months(item.endDate) : Number.POSITIVE_INFINITY;
  return rs <= ie && is <= re;
}

/** Section 8: same match key and start within 2 months, else same employer and similar title with overlapping dates. */
export function matchItem(role: ValidRole, items: readonly ExistingItem[]): ExistingItem | null {
  const key = experienceMatchKey(role.employer, role.title);
  const sameKey = items.find(
    (i) =>
      i.kind === role.kind &&
      (i.matchKey ?? experienceMatchKey(i.employer, i.title)) === key &&
      (!role.start || !i.startDate || Math.abs(months(role.start.date) - months(i.startDate)) <= 2),
  );
  if (sameKey) return sameKey;
  const employer = experienceMatchKey(role.employer, '');
  if (employer === '|') return null;
  return (
    items.find(
      (i) =>
        i.kind === role.kind &&
        experienceMatchKey(i.employer, '') === employer &&
        jaccard(i.title, role.title) >= 0.6 &&
        overlaps(role, i),
    ) ?? null
  );
}

function fillFor(role: ValidRole, item: ExistingItem): MergePlan['fillItems'][number]['set'] {
  const set: MergePlan['fillItems'][number]['set'] = {};
  if (item.employer === null && role.employer !== null) set.employer = role.employer;
  if (item.location === null && role.location !== null) set.location = role.location;
  if (item.employmentType === null && role.employmentType !== null)
    set.employmentType = role.employmentType;
  if (item.startDate === null && role.start) set.start = role.start;
  if (item.endDate === null && !item.isCurrent && role.end) set.end = role.end;
  if (item.endDate === null && !item.isCurrent && role.isCurrent) set.isCurrent = true;
  if (item.origin === 'resume') set.header = role.header;
  return set;
}

export function planMerge(
  incoming: ValidatedImport,
  existing: ExistingBank,
  hash: (normalizedFactText: string) => string,
): MergePlan {
  const plan: MergePlan = {
    insertItems: [],
    fillItems: [],
    insertFacts: [],
    refreshFactSpans: [],
    insertSkills: [],
    insertProjects: [],
    stats: { itemsMatched: 0, itemsNew: 0, factsMatched: 0, factsNew: 0 },
  };
  for (const role of incoming.roles) {
    const match = matchItem(role, existing.items);
    let ref: ItemRef;
    let prior: ExistingFact[] = [];
    if (match) {
      plan.stats.itemsMatched += 1;
      ref = { existing: match.id };
      prior = existing.facts.filter((f) => f.itemId === match.id);
      const set = fillFor(role, match);
      if (Object.keys(set).length > 0) plan.fillItems.push({ id: match.id, set });
    } else {
      plan.stats.itemsNew += 1;
      ref = { inserted: plan.insertItems.length };
      plan.insertItems.push({ ...role, matchKey: experienceMatchKey(role.employer, role.title) });
    }
    mergeFacts(role.facts, ref, prior, hash, plan);
  }
  const skillKeys = new Set(existing.skillNames.map((n) => n.toLowerCase()));
  for (const s of incoming.skills) {
    const key = s.name.toLowerCase();
    if (skillKeys.has(key)) continue;
    skillKeys.add(key);
    plan.insertSkills.push({ name: s.name });
  }
  const projectKeys = new Set(existing.projectNames.map((n) => normalizeLoose(n)));
  for (const p of incoming.projects) {
    const key = normalizeLoose(p.name);
    if (projectKeys.has(key)) continue;
    projectKeys.add(key);
    plan.insertProjects.push(p);
  }
  return plan;
}

function mergeFacts(
  facts: readonly ValidFact[],
  ref: ItemRef,
  prior: readonly ExistingFact[],
  hash: (s: string) => string,
  plan: MergePlan,
): void {
  const seen = new Set<string>();
  for (const f of facts) {
    const textHash = hash(normalizeFactText(f.text));
    if (seen.has(textHash)) continue;
    seen.add(textHash);
    const same =
      prior.find((p) => p.textHash === textHash) ??
      prior.find((p) => jaccard(p.text, f.text) >= 0.85);
    if (same) {
      plan.stats.factsMatched += 1;
      if (same.userEditedAt === null && same.origin === 'resume')
        plan.refreshFactSpans.push({ id: same.id, span: f.span });
      continue;
    }
    plan.stats.factsNew += 1;
    plan.insertFacts.push({ ...f, item: ref, textHash });
  }
}
