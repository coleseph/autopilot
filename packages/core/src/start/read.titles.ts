/** Readers 3, 5, 7 and 8 of T-866 D3: work type, titles, level and typos. */
import { type StartLevel, type WorkType } from '@autopilot/contracts';
import { inferSeniority } from '../jobs/seniority.js';
import { LEVEL_PHRASES, MANAGER_SAYINGS, WORK_TYPE_PHRASES } from './lexicon.data.js';
import { stemKey, type StartLexicon, type TitleEntry } from './lexicon.js';
import { windowAt, words, type Token } from './read.tokens.js';

export interface WorkTypeRead {
  readonly said: WorkType[];
  readonly negated: WorkType[];
  readonly from: number[];
}

export function readWorkTypes(tokens: Token[]): WorkTypeRead {
  const said = new Set<WorkType>();
  const negated = new Set<WorkType>();
  const from: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    for (const n of [3, 2, 1]) {
      const win = windowAt(tokens, i, n);
      const key = win === null ? '' : words(win);
      if (win === null || !Object.hasOwn(WORK_TYPE_PHRASES, key)) continue;
      const type = WORK_TYPE_PHRASES[key];
      if (type != null) (win[0]?.neg === true ? negated : said).add(type);
      for (const t of win) {
        t.used = true;
        from.push(t.index);
      }
      break;
    }
  }
  return { said: [...said], negated: [...negated], from };
}

export interface TitleHit {
  readonly entry: TitleEntry;
  readonly first: number;
  readonly last: number;
  readonly negated: boolean;
}

/** The title that the unused words from `i` spell, longest first. */
function titleAt(
  tokens: readonly Token[],
  i: number,
  lex: StartLexicon,
): { entry: TitleEntry; win: readonly Token[] } | null {
  for (let n = lex.titleMaxWords; n >= 1; n--) {
    const win = windowAt(tokens, i, n);
    const first = win?.[0];
    const last = win?.[n - 1];
    // A window that starts or ends on a word the fold drops ("in", "of") is a shorter window.
    if (win === null || first === undefined || last === undefined) continue;
    if (lex.normalize(first.w) === '' || lex.normalize(last.w) === '') continue;
    const entry = lex.titles.get(stemKey(lex.normalize(words(win)).split(' ')));
    if (entry !== undefined) return { entry, win };
  }
  return null;
}

/** Up to 6 words in a row that equal a title, singular or plural. The longest, leftmost wins. */
export function readTitles(tokens: Token[], lex: StartLexicon): TitleHit[] {
  const hits: TitleHit[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const found = titleAt(tokens, i, lex);
    const first = found?.win[0];
    const last = found?.win.at(-1);
    if (found === null || first === undefined || last === undefined) continue;
    for (const t of found.win) t.used = true;
    hits.push({ entry: found.entry, first: first.index, last: last.index, negated: first.neg });
  }
  return hits;
}

/** The level words next to a title, or none: "senior backend engineer" says "senior". */
function contextLevel(tokens: readonly Token[], hit: TitleHit): StartLevel | null {
  let from = hit.first;
  while (from > 0 && hit.first - from < 3 && tokens[from - 1]?.sep === false) from--;
  // "II", "III" and "IV" after a title are levels; a lone "I" is the speaker.
  const next = tokens[hit.last + 1];
  const to = next !== undefined && /^(?:ii|iii|iv)$/u.test(next.w) ? hit.last + 1 : hit.last;
  const level = inferSeniority(words(tokens.slice(from, to + 1)));
  return level === null || level === 'intern' ? null : level;
}

function phraseLevels(
  tokens: Token[],
  inContext: ReadonlySet<number>,
): { levels: StartLevel[]; from: number[] } {
  const levels: StartLevel[] = [];
  const from: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    for (const n of [2, 1]) {
      const win = windowAt(tokens, i, n);
      const level = win === null ? undefined : LEVEL_PHRASES[words(win)];
      if (win === null || level === undefined) continue;
      // A level word beside a title is read with the title; it is not a second level.
      if (!win.some((t) => inContext.has(t.index))) levels.push(level);
      for (const t of win) {
        t.used = true;
        from.push(t.index);
      }
      break;
    }
  }
  return { levels, from };
}

/** One level, or none when the message names two that differ. */
export function readLevel(
  tokens: Token[],
  hits: readonly TitleHit[],
  text: string,
): { level: StartLevel | null; from: number[] } {
  const found = new Set<StartLevel>();
  const inContext = new Set<number>();
  for (const h of hits) {
    const l = h.negated ? null : contextLevel(tokens, h);
    if (l !== null) found.add(l);
    for (let i = Math.max(0, h.first - 3); i < h.first; i++) inContext.add(i);
  }
  const standalone = phraseLevels(tokens, inContext);
  for (const l of standalone.levels) found.add(l);
  if (MANAGER_SAYINGS.test(text.toLowerCase())) found.add('manager');
  const [only] = found;
  return { level: found.size === 1 && only !== undefined ? only : null, from: standalone.from };
}

/** Step 8: an unused word one edit from exactly one word of a title or place. */
export function repairTypos(tokens: Token[], lex: StartLexicon): boolean {
  let any = false;
  for (const t of tokens) {
    if (t.used) continue;
    const fixed = lex.spell.fix(t.w);
    if (fixed === null) continue;
    t.w = fixed;
    any = true;
  }
  return any;
}
