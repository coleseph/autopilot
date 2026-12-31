/** Reader 1 of T-866 D3: the lowest pay. Works on the text, then maps its place to tokens. */
import { MAX_HOURLY_PAY, MAX_YEARLY_PAY, type StartPay } from '@autopilot/contracts';

export interface PayRead {
  readonly pay: StartPay | null;
  /** Character ranges to mark used: pay, and years of experience. */
  readonly ranges: readonly (readonly [number, number])[];
}

const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const UNIT = String.raw`(?:\s?(?:\/|per|an?|each)\s?(hr|hour|day|week|wk|month|mo|year|yr|annum)\b|\s(hourly|weekly|monthly|annually|yearly)\b)?`;
const PAY = new RegExp(
  String.raw`(\$\s?)?(${NUM})\s?(k\b)?(?:\s?(?:-|\u2013|to)\s?(?:\$\s?)?(${NUM})\s?(k\b)?)?${UNIT}`,
  'gu',
);
const YEARS = /\b\d{1,2}\+?\s?(?:years?|yrs?)\b(?:\s+(?:of\s+)?(?:experience|exp)\b)?/gu;
const SIX_FIGURES = /\bsix[ -]figures?\b/u;
/** "Up to", "currently" and "making" before a figure: what they have, not what they want. */
const CURRENT =
  /(?:up to|currently|making|earning|earned|at most|capped at|make now|i make|i earn|i'm at|i am at|i got|i get|paid)\s*$/u;
const NOW = /^\s?(?:a year |per year |yearly )?(?:now|today|at the moment|right now)\b/u;
const FOREIGN = /^\s?(?:eur|euros?|gbp|pounds?|cad|inr|rupees?|aud|yen|jpy|cny|mxn|chf)\b/u;

/** A figure is pay by its shape: a pay word in its clause, or nothing else in the clause. */
const CLAUSE_END_ALL = /[,;.!?]|\band\b|\bbut\b/gu;
const PAY_WORD =
  /\b(?:pay|paid|paying|salary|salaries|base|comp|compensation|ote|earn\w*|make|making|want|wants|wanting|need|looking for|at least|minimum|min|no less than|over|above|wage|wages|rate|starting|offer|offers|lowest|floor|target|expect\w*)\b/u;
// Words that may stand next to a figure in a clause that is only a figure; and after a pay figure.
const FIGURE_ONLY = new Set(
  'a an please ok okay pls jobs job roles role about around approx'.split(' '),
);
const AFTER_PAY = new Set(
  'a an year yr per hour hr hourly annually yearly annual month monthly week weekly please plus or more minimum min base salary pay ok okay only thanks job jobs role roles position starting at least'.split(
    ' ',
  ),
);

const PER_YEAR: Readonly<Record<string, number>> = {
  year: 1,
  yr: 1,
  annum: 1,
  annually: 1,
  yearly: 1,
  month: 12,
  mo: 12,
  monthly: 12,
  week: 52,
  wk: 52,
  weekly: 52,
};

function toPay(amount: number, unit: string | undefined): StartPay | null {
  if (unit === 'hr' || unit === 'hour' || unit === 'hourly') {
    const a = Math.round(amount);
    return a >= 7 && a <= MAX_HOURLY_PAY ? { amount: a, period: 'hour', currency: 'USD' } : null;
  }
  const factor = PER_YEAR[unit ?? 'year'];
  if (factor === undefined) return null;
  const yearly = Math.round(amount * factor);
  return yearly >= 10_000 && yearly <= MAX_YEARLY_PAY
    ? { amount: yearly, period: 'year', currency: 'USD' }
    : null;
}

const num = (s: string): number => Number(s.replaceAll(',', ''));

function yearsOfExperience(text: string): [number, number][] {
  return [...text.matchAll(YEARS)].map((m) => [m.index, m.index + m[0].length]);
}

/** A figure with a dollar sign, a "k" or a unit; a bare number is not pay. */
function looksLikePay(m: RegExpMatchArray): boolean {
  const [, dollar, first, k1, , k2, unit1, unit2] = m;
  const marked = dollar !== undefined || k1 !== undefined || k2 !== undefined;
  return first !== undefined && (marked || (unit1 ?? unit2) !== undefined);
}

/** What they have now, or money in another currency: not a lowest pay. */
function notAWish(lower: string, start: number, end: number): boolean {
  const before = lower.slice(Math.max(0, start - 14), start);
  const after = lower.slice(end, end + 24);
  return CURRENT.test(before) || /[£€]\s?$/u.test(before) || NOW.test(after) || FOREIGN.test(after);
}

const wordsOf = (s: string): string[] => s.split(/[^a-z']+/u).filter((w) => w !== '');

type Breaks = readonly (readonly [number, number])[];

/** Where the clauses end (once per message, so that a message full of figures stays linear). */
function clauseBreaks(lower: string): Breaks {
  return [...lower.matchAll(CLAUSE_END_ALL)].map((m) => [m.index, m.index + m[0].length]);
}

/** The clause that holds a figure, as the words before it and the words after it. */
function clauseAround(
  lower: string,
  breaks: Breaks,
  start: number,
  end: number,
): { before: string; after: string } {
  let from = 0;
  let to = lower.length;
  for (const [a, b] of breaks) {
    if (b <= start) from = b;
    else if (a >= end) {
      to = a;
      break;
    }
  }
  return { before: lower.slice(from, start), after: lower.slice(end, to) };
}

function bareFigureOk(lower: string, breaks: Breaks, start: number, end: number): boolean {
  const { before, after } = clauseAround(lower, breaks, start, end);
  const after$ = after.replace(/^\s*\+/u, '');
  const outside = [...wordsOf(before), ...wordsOf(after$)];
  if (outside.every((w) => FIGURE_ONLY.has(w))) return true;
  return (
    PAY_WORD.test(`${before} ${after.slice(0, 24)}`) &&
    wordsOf(after$).every((w) => AFTER_PAY.has(w))
  );
}

const first401 = (m: RegExpMatchArray): boolean => m[2] === '401' || m[2] === '403';

function payOf(m: RegExpMatchArray): StartPay | null {
  const [, , first, k1, second, k2, unit1, unit2] = m;
  if (first === undefined) return null;
  const low = num(first);
  const thousand = k1 !== undefined || (second !== undefined && k2 !== undefined && low < 1_000);
  return toPay(thousand ? low * 1_000 : low, unit1 ?? unit2);
}

export function readPay(text: string): PayRead {
  const ranges = yearsOfExperience(text);
  const hidden = ranges.reduce(
    (acc, [a, b]) => acc.slice(0, a) + ' '.repeat(b - a) + acc.slice(b),
    text.toLowerCase(),
  );
  let pay: StartPay | null = null;
  const six = SIX_FIGURES.exec(hidden);
  if (six !== null) {
    pay = { amount: 100_000, period: 'year', currency: 'USD' };
    ranges.push([six.index, six.index + six[0].length]);
  }
  const breaks = clauseBreaks(hidden);
  for (const m of hidden.matchAll(PAY)) {
    if (!looksLikePay(m)) continue;
    const end = m.index + m[0].length;
    if (!bareFigureOk(hidden, breaks, m.index, end) || first401(m)) continue;
    ranges.push([m.index, end]);
    if (pay === null && !notAWish(hidden, m.index, end)) pay = payOf(m);
  }
  return { pay, ranges };
}
