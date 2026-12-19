/**
 * Beta-binomial statistics for outcome analytics (T-507, doc 04 section 9). A rate is the
 * posterior Beta(a0 + k, b0 + n - k) of a binomial with a flat Beta(1, 1) prior, so a small
 * sample gives a wide interval and never a confident-looking number. Everything here is
 * deterministic (no sampling): quantiles by bisection, comparisons by fixed-grid integration.
 */

const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

export function lnGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const z = x - 1;
  let a = 0.99999999999980993;
  const t = z + 7.5;
  LANCZOS.forEach((c, i) => {
    a += c / (z + i + 1);
  });
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

const lnBeta = (a: number, b: number): number => lnGamma(a) + lnGamma(b) - lnGamma(a + b);

/** Continued fraction for the incomplete beta function (modified Lentz). */
function betaCf(x: number, a: number, b: number): number {
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-14) break;
  }
  return h;
}

/** Regularised incomplete beta I_x(a, b): the Beta(a, b) CDF. */
export function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(a * Math.log(x) + b * Math.log(1 - x) - lnBeta(a, b));
  return x < (a + 1) / (a + b + 2)
    ? (front * betaCf(x, a, b)) / a
    : 1 - (front * betaCf(1 - x, b, a)) / b;
}

export function betaPdf(x: number, a: number, b: number): number {
  if (x <= 0 || x >= 1) return 0;
  return Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x) - lnBeta(a, b));
}

export function betaQuantile(p: number, a: number, b: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (betaCdf(mid, a, b) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface Rate {
  /** Successes and trials behind the rate. */
  readonly k: number;
  readonly n: number;
  /** Posterior mean. */
  readonly mean: number;
  /** Equal-tailed credible interval. */
  readonly lo: number;
  readonly hi: number;
  /** Interval mass, e.g. 0.9. */
  readonly level: number;
}

export const CREDIBLE_LEVEL = 0.9;

export function rateOf(k: number, n: number, level = CREDIBLE_LEVEL): Rate {
  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 0 || n < k) {
    throw new RangeError('rate needs integers with 0 <= k <= n');
  }
  const a = 1 + k;
  const b = 1 + n - k;
  const tail = (1 - level) / 2;
  return {
    k,
    n,
    mean: a / (a + b),
    lo: betaQuantile(tail, a, b),
    hi: betaQuantile(1 - tail, a, b),
    level,
  };
}

const GRID = 4000;

/** P(rate A > rate B) under the two posteriors, by midpoint integration of f_A(x) F_B(x). */
export function probBetter(a: { k: number; n: number }, b: { k: number; n: number }): number {
  const a1 = 1 + a.k;
  const b1 = 1 + a.n - a.k;
  const a2 = 1 + b.k;
  const b2 = 1 + b.n - b.k;
  let sum = 0;
  for (let i = 0; i < GRID; i += 1) {
    const x = (i + 0.5) / GRID;
    sum += betaPdf(x, a1, b1) * betaCdf(x, a2, b2);
  }
  return Math.min(1, Math.max(0, sum / GRID));
}
