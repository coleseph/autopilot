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

/** What a figure counts: loans, users or races are not pay, whatever the sign. */
const NOT_PAY_AFTER =
  /^\s?(?:in\s+(?:\w+\s+)?(?:loans?|debt)|(?:of\s+)?(?:users|customers|people|employees|followers|miles|steps|races?|subscribers|views|members|students|records|rows|requests|visitors|lines)|(?:run|race|marathon|walk)s?)\b/u;
const NOT_PAY_BEFORE =
  /(?:owe|owed|debt|loans?|raised|team of|budget of|ran|run|ran a|saved|\bin)\s*$/u;
/** A bare "90k" with no dollar sign or unit needs a word about money close by. */
const PAY_WORD =
  /\b(?:pay|salary|salaries|make|making|earn\w*|paid|comp|compensation|wage|wages|base|at least|minimum|min|lowest|floor|above|over|rate|income|per|offer|offers)\b/u;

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
  if (NOT_PAY_AFTER.test(lower.slice(end, end + 30))) return true;
  if (NOT_PAY_BEFORE.test(lower.slice(Math.max(0, start - 14), start))) return true;
  const before = lower.slice(Math.max(0, start - 14), start);
  const after = lower.slice(end, end + 24);
  return CURRENT.test(before) || /[£€]\s?$/u.test(before) || NOW.test(after) || FOREIGN.test(after);
}

function bareFigureOk(m: RegExpMatchArray, lower: string, start: number, end: number): boolean {
  const [, dollar, first = '0', k1, , k2, unit1, unit2] = m;
  if ([dollar, unit1, unit2].some((x) => x !== undefined)) return true;
  // A bare "401k" is a retirement plan; "150k" next to a title is pay; a small figure ("10k") is a
  // race or a user count unless a money word is close.
  if (first === '401' || first === '403') return false;
  const thousands = num(first) >= 30 && num(first) < 1_000;
  if (thousands && [k1, k2].some((x) => x !== undefined)) return true;
  const near = lower.slice(Math.max(0, start - 40), start) + lower.slice(end, end + 25);
  return PAY_WORD.test(near);
}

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
  for (const m of hidden.matchAll(PAY)) {
    if (!looksLikePay(m)) continue;
    const end = m.index + m[0].length;
    if (!bareFigureOk(m, hidden, m.index, end)) continue;
    ranges.push([m.index, end]);
    if (pay === null && !notAWish(hidden, m.index, end)) pay = payOf(m);
  }
  return { pay, ranges };
}
