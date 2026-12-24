/**
 * Scam-posting score (CO-16 part 2, TM-DSC-02). Deterministic and explainable: each signal is a
 * named code with a fixed weight, and a posting at or above `SCAM_THRESHOLD` is hidden from every
 * feed and queued for human review. No model call and no backtracking pattern over posting text:
 * the text is cut to a fixed length and matched with `includes` on lower-cased sentences (splits are single-character classes), so a
 * hostile description cannot make this slow. The result carries codes only; the posting text is
 * never copied into it.
 */

export const SCAM_SIGNALS = [
  'payment_request',
  'off_platform_contact',
  'apply_host_mismatch',
  'pay_above_band',
  'free_mail_contact',
] as const;
export type ScamSignal = (typeof SCAM_SIGNALS)[number];

/** Weights: a payment ask alone flags; every other signal needs a second one. */
export const SCAM_WEIGHTS: Readonly<Record<ScamSignal, number>> = {
  payment_request: 6,
  off_platform_contact: 3,
  apply_host_mismatch: 4,
  pay_above_band: 2,
  free_mail_contact: 3,
};
export const SCAM_THRESHOLD = 6;

/** Text beyond this many characters is not read (descriptions are capped at 60,000 upstream). */
const MAX_TEXT = 20_000;

export interface ScamInput {
  readonly title: string;
  readonly description: string;
  /** The apply link (the canonical URL). */
  readonly applyUrl: string | null;
  /** The company's own domain from the registry, when known. */
  readonly companyDomain: string | null;
  /** The ATS the posting came from (the board's `ats`), when known. */
  readonly boardAts: string | null;
  readonly seniority: string | null;
  readonly compMin: number | null;
  readonly compMax: number | null;
  readonly compPeriod: 'year' | 'month' | 'hour' | null;
  /** Annual figures are compared in USD only; other currencies are not scored. */
  readonly compCurrency: string | null;
}

export interface ScamResult {
  readonly score: number;
  readonly signals: readonly ScamSignal[];
  readonly flagged: boolean;
}

const ATS_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  greenhouse: ['greenhouse.io'],
  lever: ['lever.co'],
  ashby: ['ashbyhq.com'],
};

/** A sentence that denies the thing it mentions ("we never ask for a fee") is not a request. */
const NEGATORS = [
  'never ',
  'no fee',
  'no fees',
  'not ask',
  "won't ask",
  'not pay',
  "don't pay",
  'without paying',
  'no cost',
  'free of charge',
  'not required to pay',
  'beware',
  'scam',
  'fraud',
  'reimburs',
];

/** Wording that is a demand for money or goods wherever it appears. */
const DEMAND_PHRASES = [
  'pay a fee',
  'pay a small fee',
  'pay the fee',
  'send a deposit',
  'purchase your own',
  'buy your own',
  'pay for your own',
  'onboarding payment',
  'we will send you a check',
  'we will send you a cheque',
  'deposit the check',
  'deposit the cheque',
  'cashier check',
  'cashiers check',
  'wire the ',
  'by gift card',
  'buy gift card',
  'purchase gift card',
  'gift card codes',
];

/** A fee is a demand only when the same sentence says the candidate pays it. */
const FEE_PHRASES = [
  'registration fee',
  'training fee',
  'application fee',
  'processing fee',
  'starter kit fee',
  'background check fee',
  'security deposit',
  'refundable deposit',
];
const MONEY_CUES = [
  '$',
  'pay',
  'candidates',
  'applicants',
  'one-time',
  'non-refundable',
  'is required',
  'are required',
  'deducted',
];

const OFF_PLATFORM = ['telegram', 'whatsapp', 'wechat', 'signal app', 'hangouts'];
const OFF_PLATFORM_CONTEXT = [
  'contact',
  'message',
  'text',
  'reach',
  'apply',
  'interview',
  'chat',
  'add',
];

const FREE_MAIL = [
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'icloud.com',
  'mail.com',
  'gmx.com',
];

const sentences = (text: string): string[] =>
  text
    .slice(0, MAX_TEXT)
    .toLowerCase()
    .split(/[.!?\n]/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');

const denies = (s: string): boolean => NEGATORS.some((n) => s.includes(n));

function paymentRequest(parts: readonly string[]): boolean {
  return parts.some(
    (s) =>
      !denies(s) &&
      (DEMAND_PHRASES.some((p) => s.includes(p)) ||
        (FEE_PHRASES.some((p) => s.includes(p)) && MONEY_CUES.some((c) => s.includes(c)))),
  );
}

/** Telegram or WhatsApp named as the way to reach the recruiter or apply. */
function offPlatformContact(parts: readonly string[]): boolean {
  return parts.some(
    (s) =>
      !denies(s) &&
      OFF_PLATFORM.some((p) => s.includes(p)) &&
      OFF_PLATFORM_CONTEXT.some((c) => s.includes(c)),
  );
}

/** A recruiter or contact address on a free mail provider. */
function freeMailContact(text: string): boolean {
  for (const raw of text.slice(0, MAX_TEXT).toLowerCase().split(/\s+/u)) {
    const at = raw.lastIndexOf('@');
    if (at < 1) continue;
    const domain = raw
      .slice(at + 1)
      .replaceAll(/[^a-z0-9.-]/gu, '')
      .replace(/\.$/u, '');
    if (FREE_MAIL.includes(domain)) return true;
  }
  return false;
}

const hostIn = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

/**
 * The apply link must be on the ATS the board is registered under, or on the company's own domain.
 * A missing or unparsable link is not a mismatch here (`untrusted_apply_url` in the ghost score
 * already covers it); a link on a different known ATS than the board is.
 */
function applyHostMismatch(input: ScamInput): boolean {
  if (input.applyUrl === null || input.applyUrl === '') return false;
  let host: string;
  try {
    host = new URL(input.applyUrl).hostname.toLowerCase().replace(/\.$/u, '');
  } catch {
    return false;
  }
  const expected = input.boardAts === null ? undefined : ATS_DOMAINS[input.boardAts];
  if (expected === undefined) return false;
  if (expected.some((d) => hostIn(host, d))) return false;
  const own = input.companyDomain
    ?.toLowerCase()
    .replace(/^www\./u, '')
    .trim();
  return !(own !== undefined && own !== '' && hostIn(host, own));
}

/**
 * Annual USD ceilings for pay that is far above the band (about twice what the level pays).
 * PLACEHOLDER: fixed numbers per seniority, not data. Replace with per-title bands from O*NET or
 * BLS OEWS once imported (follow-up); the signal weighs 2, so it never flags a posting alone.
 */
const BAND_CEILING_USD: Readonly<Record<string, number>> = {
  intern: 120_000,
  junior: 220_000,
  mid: 380_000,
  senior: 600_000,
};

const annual = (v: number, period: ScamInput['compPeriod']): number =>
  period === 'hour' ? v * 2_080 : period === 'month' ? v * 12 : v;

function payAboveBand(input: ScamInput): boolean {
  if (input.compMax === null || input.compCurrency !== 'USD') return false;
  const level = input.seniority ?? seniorityFromTitle(input.title);
  const ceiling = level === null ? undefined : BAND_CEILING_USD[level];
  return ceiling !== undefined && annual(input.compMax, input.compPeriod ?? 'year') > ceiling;
}

function seniorityFromTitle(title: string): string | null {
  const t = title.toLowerCase();
  if (t.includes('intern')) return 'intern';
  if (t.includes('junior') || t.includes('entry level') || t.includes('entry-level'))
    return 'junior';
  return null;
}

export function scamScore(input: ScamInput): ScamResult {
  const parts = sentences(`${input.title}.\n${input.description}`);
  const signals: ScamSignal[] = [];
  if (paymentRequest(parts)) signals.push('payment_request');
  if (offPlatformContact(parts)) signals.push('off_platform_contact');
  if (applyHostMismatch(input)) signals.push('apply_host_mismatch');
  if (payAboveBand(input)) signals.push('pay_above_band');
  if (freeMailContact(input.description)) signals.push('free_mail_contact');
  const score = signals.reduce((n, s) => n + SCAM_WEIGHTS[s], 0);
  return { score, signals, flagged: score >= SCAM_THRESHOLD };
}
