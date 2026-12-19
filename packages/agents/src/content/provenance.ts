/**
 * Provenance check for a generated post (T-606). The post cites fact ids; this refuses it unless
 * every cited id is one we supplied, every number it states is in a cited fact, it carries no
 * link, address or @-mention the facts do not, it avoids the user's banned phrases and it fits the
 * platform. It is deterministic and runs before a draft is created; the full claim validator
 * (T-401) re-checks the stored draft when it lands.
 */
import type { PostFact } from './facts.js';

export type Platform = 'linkedin' | 'blog';

export interface GeneratedPost {
  readonly title: string | null;
  readonly body: string;
  readonly factIds: readonly string[];
}

export type PostProblem =
  | 'unknown_fact'
  | 'no_facts_cited'
  | 'unsupported_number'
  | 'unsupported_link'
  | 'banned_phrase'
  | 'too_long'
  | 'too_short'
  | 'missing_title'
  | 'too_many_hashtags';

export const LIMITS: Readonly<Record<Platform, { min: number; max: number }>> = {
  linkedin: { min: 200, max: 3_000 },
  blog: { min: 1_500, max: 20_000 },
};
const MAX_HASHTAGS = 3;

/** Removes leading and trailing characters from `chars` with two index scans (no regex). */
function trimChars(text: string, leading: string, trailing: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && leading.includes(text.charAt(start))) start += 1;
  while (end > start && trailing.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

function numbersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\d[\d,.]*/g)) {
    const n = trimChars(m[0], '', ',.').replaceAll(',', '');
    if (n !== '') out.push(n);
  }
  return out;
}

function hasUnsupportedLink(body: string, factText: string): boolean {
  for (const token of body.split(/\s+/)) {
    const t = trimChars(token, `("'[`, `)"'],.;:!?`);
    const linkLike = t.includes('@') || /^(https?:\/\/|www\.)/i.test(t);
    if (linkLike && !factText.includes(t)) return true;
  }
  return false;
}

export function checkPostProvenance(
  post: GeneratedPost,
  platform: Platform,
  supplied: readonly PostFact[],
  bannedPhrases: readonly string[],
): PostProblem[] {
  const problems: PostProblem[] = [];
  const byId = new Map(supplied.map((f) => [f.id, f]));
  if (post.factIds.length === 0) problems.push('no_facts_cited');
  const cited: PostFact[] = [];
  for (const id of new Set(post.factIds)) {
    const fact = byId.get(id);
    if (fact === undefined) problems.push('unknown_fact');
    else cited.push(fact);
  }
  const factText = cited.map((f) => f.text).join('\n');
  const allowed = new Set(numbersIn(factText));
  if (numbersIn(`${post.title ?? ''}\n${post.body}`).some((n) => !allowed.has(n))) {
    problems.push('unsupported_number');
  }
  if (hasUnsupportedLink(`${post.title ?? ''} ${post.body}`, factText)) {
    problems.push('unsupported_link');
  }
  const lower = `${post.title ?? ''}\n${post.body}`.toLowerCase();
  if (bannedPhrases.some((p) => p.trim() !== '' && lower.includes(p.toLowerCase()))) {
    problems.push('banned_phrase');
  }
  const { min, max } = LIMITS[platform];
  if (post.body.length > max) problems.push('too_long');
  if (post.body.length < min) problems.push('too_short');
  if (platform === 'blog' && (post.title === null || post.title.trim() === '')) {
    problems.push('missing_title');
  }
  if (platform === 'linkedin' && (post.body.match(/(^|\s)#\w/g)?.length ?? 0) > MAX_HASHTAGS) {
    problems.push('too_many_hashtags');
  }
  return [...new Set(problems)];
}
