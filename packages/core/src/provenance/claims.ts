/**
 * Checks one generated claim against the facts it cites (T-401). Deterministic and pure: a claim
 * passes only when every number, posting term and assertion of scope in it is backed by a cited
 * fact. Fact and claim text never appear in an issue's detail (they are S1/S2 user data).
 */
import { contentWords, numbersIn, toolInQuotes } from '../experience/faithfulness.js';
import { normalizeLoose } from '../experience/normalize.js';
import { findBannedPhrases } from '../voice/banned.js';
import { trimEnd, trimStart } from './text.js';
import {
  isJob,
  type CitableFact,
  type Claim,
  type ProvenanceIssue,
  type VoiceRules,
} from './types.js';

export const MAX_CLAIM_CHARS = 400;

/**
 * Words that assert scope, authority or an outcome. Each group must be backed by a word of the same
 * group in a cited fact: "led a team" over a fact that says "worked on a team" is a new claim.
 * Matching is on lowercased whole words, by exact form or prefix.
 */
const CLAIM_GROUPS: readonly {
  key: string;
  exact?: readonly string[];
  prefix?: readonly string[];
}[] = [
  { key: 'lead', exact: ['lead', 'leads', 'leading', 'led', 'leader', 'leaders', 'leadership'] },
  { key: 'manage', prefix: ['manag'] },
  { key: 'mentor', prefix: ['mentor', 'coach'] },
  { key: 'supervise', prefix: ['supervis'] },
  { key: 'direct', exact: ['directed', 'directing', 'director', 'directors'] },
  { key: 'head', exact: ['headed', 'head of'] },
  { key: 'hire', exact: ['hire', 'hired', 'hires', 'hiring', 'recruited', 'recruiting'] },
  { key: 'found', exact: ['founded', 'founder', 'co-founded', 'cofounded', 'co-founder'] },
  { key: 'own', exact: ['owned', 'owner', 'owning', 'ownership'] },
  { key: 'architect', prefix: ['architect'] },
  { key: 'promote', exact: ['promoted', 'promotion', 'promotions'] },
  { key: 'award', prefix: ['award'] },
  { key: 'patent', prefix: ['patent'] },
  { key: 'publish', prefix: ['publish'] },
  { key: 'certify', prefix: ['certif'] },
  { key: 'revenue', prefix: ['revenue', 'profit'] },
  { key: 'budget', prefix: ['budget'] },
  { key: 'spearhead', prefix: ['spearhead'] },
  { key: 'oversee', exact: ['oversaw', 'oversight'], prefix: ['oversee'] },
  { key: 'drive', exact: ['drove', 'drive', 'drives', 'driving', 'driven'] },
  { key: 'orchestrate', prefix: ['orchestrat'] },
  { key: 'champion', prefix: ['champion'] },
  { key: 'pioneer', prefix: ['pioneer'] },
  { key: 'scale', exact: ['scaled', 'scaling'] },
  {
    key: 'increase',
    exact: ['grew', 'grow', 'grows', 'growing', 'grown', 'growth'],
    prefix: ['increas', 'boost'],
  },
  {
    key: 'multiply',
    exact: ['doubled', 'doubling', 'tripled', 'tripling', 'quadrupled', 'halved', 'halving'],
  },
  {
    key: 'reduce',
    exact: ['cut', 'cuts', 'cutting', 'lowered', 'slashed'],
    prefix: ['reduc', 'decreas'],
  },
  { key: 'save', exact: ['save', 'saves', 'saved', 'saving', 'savings'] },
  { key: 'sole', exact: ['sole', 'solely', 'single-handedly', 'singlehandedly'] },
  { key: 'first', exact: ['first'] },
  { key: 'only', exact: ['only'] },
];

/**
 * Rephrasing words a tailored claim may use without a fact saying them. Kept short on purpose:
 * anything that adds scope or an outcome belongs in CLAIM_GROUPS, not here.
 */
const NEUTRAL = new Set(
  contentWords(
    'built create created develop developed design designed implement implemented deliver delivered work worked use used using including through enabling helping supporting resulting responsible',
  ),
);

/** Lowercased word tokens of `s`, hyphenated words kept whole, plus two-word sequences. */
function wordTokens(s: string): Set<string> {
  const words = normalizeLoose(s)
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w !== '');
  const out = new Set(words);
  for (let i = 0; i + 1 < words.length; i++) out.add(`${words[i] ?? ''} ${words[i + 1] ?? ''}`);
  return out;
}

export function claimGroupsIn(s: string): Set<string> {
  const tokens = wordTokens(s);
  const hits = new Set<string>();
  for (const g of CLAIM_GROUPS) {
    for (const t of tokens) {
      if (g.exact?.includes(t) || g.prefix?.some((p) => t.startsWith(p))) {
        hits.add(g.key);
        break;
      }
    }
  }
  return hits;
}

/**
 * "one" is too common in ordinary prose ("one of the first") to count as a claimed number; every
 * other written-out number does count. Digits always count.
 */
function claimedNumbers(text: string): number[] {
  // Split rather than strip, so the pieces are scanned separately and nothing is rejoined.
  return text.split(/(?<![\p{L}\p{N}])one(?![\p{L}\p{N}])/iu).flatMap((part) => numbersIn(part));
}

/**
 * Words that say someone was employed (T-844). A claim that rests only on a project, a course or
 * volunteering may not use one unless a cited fact does: "worked as a developer" over a class
 * project invents a job. Job titles count too ("Backend engineer who built ..."). Checked as whole
 * words and two-word sequences.
 */
const EMPLOYMENT = new Set([
  ...(
    'employed employee employer employers employment job jobs position positions intern interns interned ' +
    'internship internships contractor contracting freelance freelancer freelanced freelancing colleague ' +
    'colleagues coworker coworkers co-worker co-workers boss payroll salary salaried full-time part-time ' +
    'joined professional professionally ' +
    'engineer developer programmer manager analyst administrator consultant specialist technician designer ' +
    'architect scientist assistant associate executive'
  ).split(' '),
  ...[
    'worked at',
    'worked for',
    'worked as',
    'working at',
    'working for',
    'working as',
    'work at',
    'work as',
    'work experience',
    'industry experience',
    'of experience',
    'experience as',
    'years experience',
    'my role',
    'role as',
    'role at',
    'on staff',
    'at work',
    'full time',
    'part time',
  ],
]);

/** The words in `text` that claim employment and that `supportText` does not hold. */
export function employmentWords(text: string, supportText: string): string[] {
  const support = wordTokens(supportText);
  return [...wordTokens(text)].filter((t) => EMPLOYMENT.has(t) && !support.has(t));
}

/** Blocks a claim of employment when nothing cited comes from a job. */
function checkEmployment(
  text: string,
  cited: readonly CitableFact[],
  supportText: string,
  add: Add,
): void {
  if (cited.some(isJob)) return;
  if (employmentWords(text, supportText).length > 0)
    add('unsupported_claim', 'block', 'employment');
}

export interface ClaimCheckOptions {
  /** Where this claim sits in the document, used as the issue path. */
  readonly path: string;
  /** When set, every cited fact must belong to this experience item (a bullet under a role). */
  readonly itemId?: string;
  readonly postingTerms: readonly string[];
  readonly bannedPhrases: readonly string[];
  readonly voice?: VoiceRules | null;
  /** Names a claim may use without a fact saying them (the posting's company and job title). */
  readonly allowedEntities?: readonly string[];
}

export type Add = (
  code: ProvenanceIssue['code'],
  severity: ProvenanceIssue['severity'],
  detail?: string,
) => void;

/** Resolves citations. Returns the cited facts that exist (and belong to `itemId` when set). */
function resolveCitations(
  claim: Claim,
  facts: ReadonlyMap<string, CitableFact>,
  itemId: string | undefined,
  add: Add,
): CitableFact[] {
  const cited: CitableFact[] = [];
  for (const id of new Set(claim.factIds)) {
    const f = facts.get(id);
    if (f === undefined) {
      add('unknown_fact', 'block', id);
      continue;
    }
    if (itemId !== undefined && f.itemId !== itemId) add('cross_role_citation', 'block', id);
    cited.push(f);
  }
  if (claim.factIds.length === 0) add('uncited', 'block');
  return cited;
}

/** Every value in the claim must appear in a cited fact or its stored metric. */
export function checkNumbers(
  text: string,
  cited: readonly CitableFact[],
  supportText: string,
  add: Add,
): void {
  const known = [
    ...numbersIn(supportText),
    ...cited.flatMap((f) =>
      f.metricValue === null || f.metricValue === undefined ? [] : [f.metricValue],
    ),
  ];
  for (const n of new Set(claimedNumbers(text))) {
    if (!known.some((k) => Math.abs(k - n) < 1e-9)) add('invented_number', 'block', String(n));
  }
}

/** Posting terms only where a cited fact supports them (no keyword stuffing). */
function checkTerms(text: string, supportText: string, terms: readonly string[], add: Add): void {
  for (const term of terms) {
    if (toolInQuotes(term, [text]) && !toolInQuotes(term, [supportText])) {
      add('unsupported_term', 'block', normalizeLoose(term));
    }
  }
}

const WORD_CHAR = /^[\p{L}\p{N}]$/u;
const notWordChar = (c: string): boolean => !WORD_CHAR.test(c);

/** Capitalised words, acronyms and dotted names a claim may use without a fact saying them. */
const ENTITY_ALLOW = new Set(
  (
    'i january february march april may june july august september october november december ' +
    'monday tuesday wednesday thursday friday saturday sunday ' +
    'api apis ui ux ci cd qa etl sla slas slo slos kpi kpis'
  ).split(' '),
);
const SENTENCE_END = /[.!?:;]$/u;

/**
 * Words that may start a sentence without a fact containing them: common resume verbs and the
 * nouns a summary starts with. Any other capitalised first word is checked like a name, so
 * "Google partnered with us" cannot slip through as sentence case. Words ending in -ed, -ing or -ly
 * are taken as ordinary verbs and adverbs.
 */
const COMMON_INITIAL = new Set(
  (
    'a an the this that these those my our i as at by for from in into on over to under with without while when where after before during ' +
    'built build builds cut cuts drove led ran set made wrote rewrote rebuilt began begun took gave kept met won grew held ' +
    'own run write lead make help helps work works ship ships use uses' +
    ' engineer engineers developer developers manager analyst analysts designer scientist administrator architect consultant specialist ' +
    'backend frontend front-end back-end full-stack fullstack senior staff principal junior lead data product software platform ' +
    'site systems system web mobile cloud security machine infrastructure operations ops devops technical team hands-on experienced'
  ).split(' '),
);
const ORDINARY_SUFFIX = /(?:ed|ing|ly)$/u;

/** Characters or shapes that make a token a link or an address, never allowed without support. */
const LINKISH = /:\/\/|^www\.|@/u;

function isUnsupportedName(
  raw: string,
  word: string,
  lower: string,
  startsSentence: boolean,
): boolean {
  if (LINKISH.test(raw)) return true;
  if (/^[A-Z][A-Z0-9&]+s?$/u.test(word) && /[A-Z].*[A-Z]/u.test(word)) return true; // acronym
  // product.name or domain; a leading digit ("3d.js") is still a name
  if (/^[\p{L}\p{N}][\p{L}\p{N}-]*\.\p{L}[\p{L}\p{N}.-]*$/u.test(word)) return true;
  if (!/^\p{Lu}/u.test(word)) return false;
  if (!startsSentence) return true;
  return !COMMON_INITIAL.has(lower) && !ORDINARY_SUFFIX.test(lower);
}

/**
 * Names the cited facts don't contain: a capitalised word (a sentence's first word too, unless it
 * is a common verb or role noun), an acronym, a dotted product or domain name ("Node.js",
 * "example.com"), a link or an address. Posting terms are left to checkTerms so one problem gives
 * one issue. Matching against the facts ignores case.
 */
export function checkEntities(
  text: string,
  supportText: string,
  terms: readonly string[],
  add: Add,
): void {
  const support = new Set(
    normalizeLoose(supportText)
      .split(/[^\p{L}\p{N}.&'-]+/u)
      .flatMap((w) => [w, trimEnd(w, (c) => c === '.' || c === "'" || c === '-')]),
  );
  const term = new Set(terms.map(normalizeLoose));
  let sentenceStart = true;
  for (const raw of text.split(/\s+/u)) {
    const word = trimEnd(trimStart(raw, notWordChar), notWordChar);
    const startsSentence = sentenceStart;
    sentenceStart = raw === '' ? sentenceStart : SENTENCE_END.test(raw);
    const lower = normalizeLoose(word);
    const known = word === '' || ENTITY_ALLOW.has(lower) || term.has(lower) || support.has(lower);
    if ((!known || LINKISH.test(raw)) && isUnsupportedName(raw, word, lower, startsSentence)) {
      // One issue per claim is enough to block it; the detail never names the word.
      add('unsupported_claim', 'block', 'entity');
      return;
    }
  }
}

/** A currency symbol is a money claim: it needs a cited fact that names money the same way. */
function checkCurrency(text: string, supportText: string, add: Add): void {
  for (const sym of ['$', '€', '£', '¥']) {
    if (text.includes(sym) && !supportText.includes(sym)) {
      add('unsupported_claim', 'block', 'currency');
      return;
    }
  }
}

/** Scope words need a same-kind word in a cited fact; other content words may drift only a little. */
function checkWording(text: string, supportText: string, add: Add): void {
  const backed = claimGroupsIn(supportText);
  for (const g of claimGroupsIn(text)) if (!backed.has(g)) add('unsupported_claim', 'block', g);

  const supportWords = new Set(contentWords(supportText));
  const words = new Set(contentWords(text));
  const extra = [...words].filter((w) => !supportWords.has(w) && !NEUTRAL.has(w)).length;
  const ratio = words.size === 0 ? 0 : extra / words.size;
  if (extra > 6 && ratio > 0.5) add('claim_drift', 'block', String(extra));
  else if (extra > 3 && ratio > 0.3) add('claim_drift', 'warn', String(extra));
}

export function checkVoice(text: string, v: VoiceRules | null | undefined, add: Add): void {
  if (!v) return;
  if (v.avoidEmDash && text.includes('\u2014')) add('voice', 'warn', 'em_dash');
  if (v.avoidExclamation && text.includes('!')) add('voice', 'warn', 'exclamation');
  if (v.avoidFirstPerson && /(?<![\p{L}])(?:i|my|me)(?![\p{L}])/iu.test(text)) {
    add('voice', 'warn', 'first_person');
  }
}

const IRREGULAR_PAST = new Set(
  'built led ran wrote made did was were had took won began drove grew held kept met sold taught thought brought'.split(
    ' ',
  ),
);

const PRESENT_HISTORY = new Set(['am', 'currently', 'joined']);
/** First-person possessives and objects: with the entity they claim a tie to it ("my days at"). */
const FIRST_PERSON = new Set(['my', 'our', 'me', 'us', 'mine', 'ours']);
/**
 * Nouns and verbs of past or returning work. They block on their own, so an attitude word ("inspired
 * by my time at", "excited to rejoin") never hides a history claim.
 */
const HISTORY_WORDS = new Set(
  'time years tenure internship intern stint alumni alumnus alumna former formerly previously rejoin return returning back again'.split(
    ' ',
  ),
);

/**
 * Words ending in -ed that say how the writer feels, not what happened. One is not a past verb only
 * when a preposition follows it ("excited to", "interested in"); "excited Globex engineers" still is.
 */
const ATTITUDE = new Set(
  'excited interested thrilled delighted pleased inspired motivated impressed intrigued energized'.split(
    ' ',
  ),
);
const ATTITUDE_NEXT = new Set(['to', 'by', 'about', 'in', 'with', 'for', 'at']);
/** Words ending in -ed that are never past tense. */
const NOT_PAST = new Set(['hundred', 'speed', 'embed', 'exceed', 'proceed', 'succeed', 'indeed']);

function pastByEnding(w: string, next: string | undefined): boolean {
  if (!w.endsWith('ed') || w.length <= 4 || NOT_PAST.has(w)) return false;
  return !(ATTITUDE.has(w) && next !== undefined && ATTITUDE_NEXT.has(next));
}
const WORKING = new Set(['work', 'works', 'working']);

/** Words that make the entity right after them a destination: "to Globex", "join Globex". */
const DESTINATION = new Set(['to', 'join']);

/**
 * A first-person possessive or object in a sentence naming the entity claims a tie to it ("my days
 * at Globex", "my experience from Globex", "I owe my career to Globex"), whatever the noun, unless
 * the sentence is a wish ("to <verb>" before the first mention) and every mention of the entity is
 * a destination ("excited to bring my skills to Globex").
 */
function claimsTie(words: readonly string[], named: readonly string[]): boolean {
  if (!words.some((w) => FIRST_PERSON.has(w))) return false;
  const heads = new Set(named.map((e) => /\p{L}+/u.exec(e)?.[0]));
  const at = words.flatMap((w, i) => (heads.has(w) ? [i] : []));
  // No mention found (an entity with no letter head): the tie stands, it fails safe.
  if (at.length === 0 || at.some((i) => !DESTINATION.has(String(words[i - 1])))) return true;
  // The wish form: a "to <verb>" (not "to my") before the destination word of the first mention.
  const before = words.slice(0, (at[0] ?? 0) - 1);
  return !before.some((w, i) => w === 'to' && !FIRST_PERSON.has(String(words[i + 1])));
}

/**
 * An allowed entity (the posting's company or job title) may be named, but a claim of past or
 * present work there needs a fact that names it: "I worked at Globex" is invented unless a cited
 * fact says so. Any past-tense verb or history word in a sentence that names an unsupported allowed
 * entity blocks; an attitude word followed by a preposition ("excited to") and a few -ed words that
 * are never past tense do not count.
 */
function checkAllowedEntityUse(
  text: string,
  supportText: string,
  entities: readonly string[],
  add: Add,
): void {
  const lower = normalizeLoose(text);
  const support = normalizeLoose(supportText);
  const named = entities.map(normalizeLoose).filter((e) => e !== '' && lower.includes(e));
  if (!named.some((e) => !support.includes(e))) return;
  const words = lower.split(/[^\p{L}]+/u).filter((w) => w !== '');
  const history = words.some(
    (w, i) =>
      IRREGULAR_PAST.has(w) ||
      pastByEnding(w, words[i + 1]) ||
      // Present-tense history ("I work at", "I am at", "currently") unless it is a wish ("to work").
      PRESENT_HISTORY.has(w) ||
      HISTORY_WORDS.has(w) ||
      ((WORKING.has(w) || w === 'join') && words[i - 1] !== 'to'),
  );
  if (history || claimsTie(words, named)) add('unsupported_claim', 'block', 'entity_history');
}

/** All issues for one claim. Empty means the claim is fully supported. */
export function checkClaim(
  claim: Claim,
  facts: ReadonlyMap<string, CitableFact>,
  opts: ClaimCheckOptions,
): ProvenanceIssue[] {
  const issues: ProvenanceIssue[] = [];
  const add: Add = (code, severity, detail) => {
    issues.push(
      detail === undefined
        ? { code, severity, path: opts.path }
        : { code, severity, path: opts.path, detail },
    );
  };
  const text = claim.text.trim();
  if (text === '') {
    add('empty', 'block');
    return issues;
  }
  if (text.length > MAX_CLAIM_CHARS) add('too_long', 'block', String(text.length));

  const cited = resolveCitations(claim, facts, opts.itemId, add);
  // With nothing cited, every remaining check would fail for the same reason.
  if (cited.length === 0) return issues;

  const supportText = [...cited.map((f) => f.text), ...cited.flatMap((f) => f.tools ?? [])].join(
    '\n',
  );
  checkNumbers(text, cited, supportText, add);
  checkTerms(text, supportText, opts.postingTerms, add);
  checkWording(text, supportText, add);
  checkEntities(
    text,
    supportText,
    [...opts.postingTerms, ...(opts.allowedEntities ?? []).flatMap((e) => e.split(/\s+/u))],
    add,
  );
  checkAllowedEntityUse(text, supportText, opts.allowedEntities ?? [], add);
  checkCurrency(text, supportText, add);
  // The posting's own title may be named ("for the Backend Engineer role"); claiming to have held
  // it is what checkAllowedEntityUse refuses.
  checkEmployment(text, cited, [supportText, ...(opts.allowedEntities ?? [])].join('\n'), add);
  for (const p of findBannedPhrases(text, opts.bannedPhrases)) add('banned_phrase', 'block', p);
  checkVoice(text, opts.voice, add);
  return issues;
}
