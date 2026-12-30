/**
 * Deterministic answers derived from the user's verified roles, facts and skills (T-404 section
 * 4.4). Pure. A derived value carries the ids of the facts it came from. Where the data is
 * ambiguous or missing the result is `null`, which becomes a needs-you item: never a guessed "no".
 * Callers pass only citable facts (T-401). Only jobs count towards years, employer, title and being
 * employed; projects, courses and volunteering (T-844) never do.
 */
import { normalizeLoose } from '../experience/normalize.js';
import { toolInQuotes } from '../experience/faithfulness.js';
import { isJob, type CitableFact, type SourceRole } from '../provenance/types.js';
import type { DeriveRule } from './types.js';

export interface DeriveInput {
  readonly roles: readonly SourceRole[];
  readonly facts: readonly CitableFact[];
  readonly userSkills: readonly string[];
  /** Normalized question text (lowercase letters, digits, single spaces). */
  readonly question: string;
  readonly today: Date;
}

export type Derived = {
  readonly value: string | number;
  readonly factIds: readonly string[];
} | null;

const DAY = 86_400_000;

function parseDay(s: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) ? null : t;
}

function supportingFact(role: SourceRole, facts: readonly CitableFact[]): string[] {
  const f = facts.filter((x) => x.itemId === role.id).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
  return f === undefined ? [] : [f.id];
}

function yearsExperience(i: DeriveInput): Derived {
  if (i.roles.length === 0) return null;
  const now = Date.UTC(i.today.getUTCFullYear(), i.today.getUTCMonth(), i.today.getUTCDate());
  const spans: [number, number][] = [];
  for (const r of i.roles) {
    const start = r.startDate === null ? null : parseDay(r.startDate);
    if (start === null) return null;
    const end = r.isCurrent || r.endDate === null ? now : parseDay(r.endDate);
    if (end === null || end < start) return null;
    spans.push([start, Math.min(end, now)]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curStart, curEnd] = spans[0] ?? [0, 0];
  for (const [s, e] of spans.slice(1)) {
    if (s <= curEnd) curEnd = Math.max(curEnd, e);
    else {
      total += curEnd - curStart;
      [curStart, curEnd] = [s, e];
    }
  }
  total += curEnd - curStart;
  const years = Math.floor(total / DAY / 365.25);
  return { value: years, factIds: i.roles.flatMap((r) => supportingFact(r, i.facts)) };
}

function onlyCurrent(i: DeriveInput): SourceRole | null {
  const cur = i.roles.filter((r) => r.isCurrent);
  return cur.length === 1 ? (cur[0] ?? null) : null;
}

const LEAD_INS: readonly (readonly string[])[] = [
  ['experience', 'with'],
  ['experience', 'in'],
  ['experience', 'using'],
  ['worked', 'with'],
  ['used'],
];
const STOP = new Set([
  'in',
  'at',
  'for',
  'on',
  'within',
  'during',
  'as',
  'and',
  'or',
  'do',
  'have',
  'you',
]);
const ARTICLES = new Set(['a', 'an', 'the', 'any', 'my', 'your', 'some', 'this', 'that']);

/** The skill a "do you have experience with X" question asks about: up to 5 words after the lead-in. */
export function skillSubject(normalized: string): string | null {
  const words = normalized.split(' ').filter((w) => w !== '');
  for (let i = 0; i < words.length; i++) {
    for (const lead of LEAD_INS) {
      if (!lead.every((w, k) => words[i + k] === w)) continue;
      const out: string[] = [];
      for (const w of words.slice(i + lead.length)) {
        if (STOP.has(w) || out.length >= 5) break;
        out.push(w);
      }
      const first = out[0];
      if (first === undefined || ARTICLES.has(first)) return null;
      return out.join(' ');
    }
  }
  return null;
}

const PAID = new Set(
  'professional professionally commercial industry paid work workplace job'.split(' '),
);

function hasSkill(i: DeriveInput): Derived {
  const subject = skillSubject(i.question);
  if (subject === null) return null;
  const n = normalizeLoose(subject);
  // "Professional experience with X" is a question about jobs: neither a class project nor the
  // person's own skills list answers it yes.
  const paidOnly = i.question.split(' ').some((w) => PAID.has(w));
  if (!paidOnly && i.userSkills.some((s) => normalizeLoose(s) === n)) {
    return {
      value: 'yes',
      factIds: i.facts
        .filter((f) => toolInQuotes(n, [f.text, ...(f.tools ?? [])]))
        .slice(0, 1)
        .map((f) => f.id),
    };
  }
  const support = i.facts.filter(
    (f) => (!paidOnly || isJob(f)) && toolInQuotes(n, [f.text, ...(f.tools ?? [])]),
  );
  // Never an automatic "no": a skill the facts don't show goes to the user.
  return support.length === 0
    ? null
    : { value: 'yes', factIds: support.slice(0, 2).map((f) => f.id) };
}

export function deriveAnswer(rule: DeriveRule, all: DeriveInput): Derived {
  const input: DeriveInput = { ...all, roles: all.roles.filter(isJob) };
  switch (rule) {
    case 'years_experience':
      return yearsExperience(input);
    case 'current_employer': {
      const r = onlyCurrent(input);
      return r === null || r.employer === null
        ? null
        : { value: r.employer, factIds: supportingFact(r, input.facts) };
    }
    case 'current_title': {
      const r = onlyCurrent(input);
      return r === null ? null : { value: r.title, factIds: supportingFact(r, input.facts) };
    }
    case 'currently_employed': {
      const current = input.roles.filter((r) => r.isCurrent);
      if (current.length > 1) return null;
      if (input.roles.length === 0) return null;
      const r = current[0];
      return r === undefined
        ? { value: 'no', factIds: [] }
        : { value: 'yes', factIds: supportingFact(r, input.facts) };
    }
    case 'has_skill_experience':
      return hasSkill(input);
  }
}
