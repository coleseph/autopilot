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

export function readPay(text: string): PayRead {
  const ranges: [number, number][] = [];
  for (const m of text.matchAll(YEARS)) ranges.push([m.index, m.index + m[0].length]);
  const hide = (s: string): string =>
    ranges.reduce((acc, [a, b]) => acc.slice(0, a) + ' '.repeat(b - a) + acc.slice(b), s);
  const lower = hide(text.toLowerCase());
  let pay: StartPay | null = null;
  const six = SIX_FIGURES.exec(lower);
  if (six !== null) {
    pay = { amount: 100_000, period: 'year', currency: 'USD' };
    ranges.push([six.index, six.index + six[0].length]);
  }
  for (const m of lower.matchAll(PAY)) {
    const [whole, dollar, first, k1, second, k2, unit1, unit2] = m;
    if (first === undefined) continue;
    const unit = unit1 ?? unit2;
    const hasK = k1 !== undefined || k2 !== undefined;
    if (dollar === undefined && !hasK && unit === undefined) continue;
    const end = m.index + whole.length;
    const before = lower.slice(Math.max(0, m.index - 14), m.index);
    ranges.push([m.index, end]);
    if (
      pay !== null ||
      CURRENT.test(before) ||
      NOW.test(lower.slice(end, end + 24)) ||
      /[£€]\s?$/u.test(before)
    )
      continue;
    if (FOREIGN.test(lower.slice(end, end + 10))) continue;
    const low = num(first);
    const thousand = k1 !== undefined || (second !== undefined && k2 !== undefined && low < 1_000);
    pay = toPay(thousand ? low * 1_000 : low, unit);
  }
  return { pay, ranges };
}
