/**
 * T-852: the job card's facts and the feed's sorting, quick filters and paging. Pure, and shared
 * with the phone (T-917). The state is read from and written to the address, so a filtered list
 * survives a refresh and can be shared between tabs.
 */
import { WORK_STYLES, type QueueItem, type WorkStyle } from '@autopilot/contracts';

export const PAGE_SIZE = 20;

export const FEED_VIEWS = ['matches', 'saved', 'skipped'] as const;
export type FeedView = (typeof FEED_VIEWS)[number];
export const VIEW_LABEL: Record<FeedView, string> = {
  matches: 'For you',
  saved: 'Saved',
  // The address keeps `view=skipped` so older links still open it.
  skipped: 'Hidden',
};

export const FEED_SORTS = ['best', 'newest', 'pay'] as const;
export type FeedSort = (typeof FEED_SORTS)[number];
export const SORT_LABEL: Record<FeedSort, string> = {
  best: 'Best match',
  newest: 'Newest',
  pay: 'Highest pay',
};

export const WORK_STYLE_LABEL: Record<WorkStyle, string> = {
  onsite: 'On site',
  hybrid: 'Hybrid',
  remote: 'Remote',
};

export const PAY_CHOICES = [50_000, 75_000, 100_000, 125_000, 150_000, 200_000] as const;
export const AGE_CHOICES = [1, 3, 7, 14, 30] as const;

export interface FeedState {
  readonly view: FeedView;
  readonly profile: string | null;
  readonly lane: string;
  readonly sort: FeedSort;
  /** Lowest yearly pay, from the top of the range. */
  readonly pay: number | null;
  readonly place: string;
  readonly work: WorkStyle | null;
  /** Posted at most this many days ago. */
  readonly age: number | null;
  /** Work type; offered only when some posting states one (T-830). */
  readonly type: string;
  readonly page: number;
}

const oneOf = <T extends string>(all: readonly T[], v: string | undefined): T | null =>
  all.find((a) => a === v) ?? null;

function count(v: string | undefined): number | null {
  const n = v === undefined || !/^\d{1,7}$/.test(v) ? 0 : Number(v);
  return n > 0 ? n : null;
}

export function parseFeedState(q: Readonly<Record<string, string | undefined>>): FeedState {
  return {
    view: oneOf(FEED_VIEWS, q['view']) ?? 'matches',
    profile: q['profile'] ?? null,
    lane: oneOf(['auto', 'one_tap', 'manual'], q['lane']) ?? 'one_tap',
    sort: oneOf(FEED_SORTS, q['sort']) ?? 'best',
    pay: count(q['pay']),
    place: (q['place'] ?? '').trim().slice(0, 80),
    work: oneOf(WORK_STYLES, q['work']),
    age: count(q['age']),
    type: (q['type'] ?? '').slice(0, 40),
    page: count(q['page']) ?? 1,
  };
}

/** The query string for a state, with the defaults left out. */
export function feedSearch(s: FeedState): string {
  const pairs: [string, string | number | null, (string | number)?][] = [
    ['profile', s.profile],
    ['lane', s.lane],
    ['view', s.view, 'matches'],
    ['sort', s.sort, 'best'],
    ['pay', s.pay],
    ['place', s.place, ''],
    ['work', s.work],
    ['age', s.age],
    ['type', s.type, ''],
    ['page', s.page, 1],
  ];
  return pairs
    .filter(([, value, fallback]) => value !== null && value !== fallback)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join('&');
}

const amount = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 0 });

/** Hourly and monthly figures keep their cents. */
const amount2 = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

function perText(pay: NonNullable<QueueItem['pay']>): string {
  if (pay.period === null) return '';
  if (pay.original == null) return ' a year';
  return pay.period === 'hour' ? ' an hour' : pay.period === 'month' ? ' a month' : ' a year';
}

export function payText(pay: QueueItem['pay']): string {
  if (pay === null) return 'Pay not given';
  // T-830: an hourly or monthly posting shows the figures as it wrote them; the yearly ones were
  // computed from those and only sort and filter.
  const { min, max } = pay.original ?? pay;
  const fmt = pay.original == null ? amount : amount2;
  const money = (n: number) => `${pay.currency === null ? '' : `${pay.currency} `}${fmt(n)}`;
  const per = perText(pay);
  if (min !== null && max !== null)
    return min === max ? `${money(min)}${per}` : `${money(min)} to ${fmt(max)}${per}`;
  if (min !== null) return `From ${money(min)}${per}`;
  return max === null ? 'Pay not given' : `Up to ${money(max)}${per}`;
}

export function ageText(days: number | null): string {
  if (days === null) return 'Posting date unknown';
  if (days === 0) return 'Posted today';
  return days === 1 ? 'Posted 1 day ago' : `Posted ${String(days)} days ago`;
}

export interface CardFacts {
  readonly location: string | null;
  readonly workStyle: WorkStyle | null;
  readonly pay: QueueItem['pay'];
  readonly workType: string | null;
  readonly ageDays: number | null;
}

/** The five facts every card shows, in the order they are read out. */
export function factLines(job: CardFacts): { label: string; value: string }[] {
  return [
    { label: 'Place', value: job.location ?? 'Place not given' },
    {
      label: 'Work style',
      value: job.workStyle === null ? 'Work style not given' : WORK_STYLE_LABEL[job.workStyle],
    },
    { label: 'Pay', value: payText(job.pay) },
    { label: 'Work type', value: job.workType ?? 'Work type not given' },
    { label: 'Age', value: ageText(job.ageDays) },
  ];
}

/**
 * The top of the range as yearly pay in US dollars; null when the posting gives none or uses
 * another currency, which is never compared as if it were dollars. No currency reads as dollars.
 */
export function yearlyPay(pay: QueueItem['pay']): number | null {
  if (pay === null || (pay.currency !== null && pay.currency !== 'USD')) return null;
  return pay.max ?? pay.min;
}

interface Filter {
  readonly label: string;
  readonly active: (s: FeedState) => boolean;
  readonly keeps: (job: CardFacts, s: FeedState) => boolean;
}

const FILTERS: readonly Filter[] = [
  {
    label: 'Lowest pay',
    active: (s) => s.pay !== null,
    keeps: (j, s) => (yearlyPay(j.pay) ?? 0) >= (s.pay ?? 0),
  },
  {
    label: 'Place',
    active: (s) => s.place !== '',
    keeps: (j, s) => (j.location ?? '').toLowerCase().includes(s.place.toLowerCase()),
  },
  {
    label: 'Work style',
    active: (s) => s.work !== null,
    keeps: (j, s) => j.workStyle === s.work,
  },
  {
    label: 'Posted within',
    active: (s) => s.age !== null,
    keeps: (j, s) => j.ageDays !== null && j.ageDays <= (s.age ?? 0),
  },
  { label: 'Work type', active: (s) => s.type !== '', keeps: (j, s) => j.workType === s.type },
];

export function filtersActive(s: FeedState): boolean {
  return FILTERS.some((f) => f.active(s));
}

const jobs = (n: number): string => `${String(n)} ${n === 1 ? 'job' : 'jobs'}`;

/** When the filters leave nothing: the one filter whose removal brings back the most. */
function loosen(items: readonly CardFacts[], on: readonly Filter[], s: FeedState): string | null {
  if (items.length === 0 || on.length === 0) return null;
  const gains = on.map((drop) => ({
    label: drop.label,
    n: items.filter((j) => on.every((f) => f === drop || f.keeps(j, s))).length,
  }));
  const best = gains.sort((a, b) => b.n - a.n)[0];
  return best !== undefined && best.n > 0
    ? `Loosen “${best.label}” to see ${jobs(best.n)}.`
    : `Clear the filters to see ${jobs(items.length)}.`;
}

/** Nulls last; ties keep the server's ranked order. */
function by(value: (j: CardFacts) => number | null, direction: 1 | -1) {
  return (a: CardFacts, b: CardFacts): number => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (x - y) * direction;
  };
}

export function applyFeed<T extends CardFacts>(items: readonly T[], s: FeedState) {
  const on = FILTERS.filter((f) => f.active(s));
  const kept = items.filter((j) => on.every((f) => f.keeps(j, s)));
  if (s.sort === 'newest') kept.sort(by((j) => j.ageDays, 1));
  if (s.sort === 'pay') kept.sort(by((j) => yearlyPay(j.pay), -1));
  const pages = Math.max(1, Math.ceil(kept.length / PAGE_SIZE));
  const page = Math.min(s.page, pages);
  return {
    shown: kept.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    total: kept.length,
    page,
    pages,
    loosen: kept.length === 0 ? loosen(items, on, s) : null,
  };
}
