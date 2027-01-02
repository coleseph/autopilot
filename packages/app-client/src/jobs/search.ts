/**
 * T-962: the All jobs tab. Search state lives in the address so Back and a shared link restore it.
 * Pure, and shared with the phone. Everything that came from a page (title, company, place, source
 * name) is plain text: a consumer renders it as text and never as markup (T-961 D10).
 */
import {
  JobSearchFilters,
  JOB_SEARCH_SORTS,
  POSTED_WITHIN_DAYS,
  jobsSearch,
  rolesApply,
  rolesGet,
  rolesHide,
  rolesMarked,
  rolesSave,
  callRoute,
  ApiError,
  type JobSearchQuery,
  type RoleSummary,
} from '@autopilot/contracts';
import type { Call } from '../call.js';

export const SEARCH_SORT_LABEL: Record<(typeof JOB_SEARCH_SORTS)[number], string> = {
  relevant: 'Most relevant',
  newest: 'Newest',
  pay: 'Highest pay',
  for_me: 'Best for me',
};
export const SEARCH_PAY_CHOICES = [50_000, 75_000, 100_000, 125_000, 150_000, 200_000] as const;
export const SEARCH_POSTED_CHOICES = POSTED_WITHIN_DAYS;
export const SEARCH_REMOTE_LABEL = {
  onsite: 'On site',
  hybrid: 'Hybrid',
  remote: 'Remote',
} as const;

type Raw = Readonly<Record<string, string | string[] | undefined>>;
const FILTER_KEYS = [
  'q',
  'remote',
  'minPay',
  'postedWithin',
  'sponsorship',
  'hideGhost',
  'seniority',
  'place',
  'radiusKm',
] as const;

/**
 * The search the address asks for. A value that fails its own rule is dropped on its own, so one bad
 * parameter never empties the page; `place` and `radiusKm` stand or fall together (the API refuses
 * one without the other).
 */
export function parseSearch(raw: Raw): JobSearchQuery {
  const out: Record<string, unknown> = {};
  const fields = JobSearchFilters as unknown as Record<
    string,
    { safeParse(v: unknown): { success: boolean; data?: unknown } }
  >;
  for (const key of FILTER_KEYS) {
    const value = raw[key];
    const schema = fields[key];
    if (value === undefined || schema === undefined) continue;
    const parsed = schema.safeParse(value);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  if (out['place'] === undefined || out['radiusKm'] === undefined) {
    delete out['place'];
    delete out['radiusKm'];
  }
  const sort = JOB_SEARCH_SORTS.find((s) => s === raw['sort']);
  if (sort !== undefined) out['sort'] = sort;
  const cursor = raw['cursor'];
  if (typeof cursor === 'string' && /^[\w.~-]{1,512}$/.test(cursor)) out['cursor'] = cursor;
  return out;
}

/** The query string for a search, defaults left out; `cursor` is left out unless `keepCursor`. */
export function searchHref(
  base: string,
  q: JobSearchQuery,
  change: Partial<JobSearchQuery> = {},
): string {
  const merged: Record<string, unknown> = { ...q, cursor: undefined, ...change };
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === null || v === '' || v === false) continue;
    for (const one of Array.isArray(v) ? (v as unknown[]) : [v]) {
      pairs.push(`${k}=${encodeURIComponent(String(one))}`);
    }
  }
  return pairs.length === 0 ? base : `${base}${base.includes('?') ? '&' : '?'}${pairs.join('&')}`;
}

export const searchFiltersActive = (q: JobSearchQuery): boolean =>
  FILTER_KEYS.some((k) => k !== 'q' && q[k as keyof JobSearchQuery] !== undefined);

export function searchJobs(call: Call, q: JobSearchQuery) {
  return call((opts) => callRoute(jobsSearch, { query: { ...q, limit: q.limit ?? 25 } }, opts));
}
export type RoleMarkKind = 'saved' | 'hidden';

/** Saves or hides a role, or turns the mark off (the Undo). */
export function markRole(call: Call, roleId: string, kind: RoleMarkKind, on: boolean) {
  return call((opts) =>
    callRoute(kind === 'saved' ? rolesSave : rolesHide, { params: { roleId }, body: { on } }, opts),
  );
}

/** Why Apply could not start from a search result, when the answer is about the job and not a failure. */
export type ApplyRefusal = 'not_scored' | 'not_offered' | 'role_exists';

/**
 * Apply from a search result (T-962). It takes the same path as adding a job from For you, so it
 * only works for a job we already scored for this profile. A job we have not scored, or one the queue
 * would not offer, comes back as a refusal the screen can word, never as a failure.
 */
export function applyToRole(call: Call, profileId: string, roleId: string) {
  return call(async (opts) => {
    try {
      const done = await callRoute(rolesApply, { params: { profileId, roleId } }, opts);
      return { applied: true as const, created: done.created };
    } catch (err) {
      const why: ApplyRefusal | undefined =
        err instanceof ApiError && err.body.error.code === 'conflict'
          ? (['not_scored', 'not_offered', 'role_exists'] as const).find((c) =>
              err.body.error.details?.some((d) => d.code === c),
            )
          : undefined;
      if (why !== undefined) return { applied: false as const, why };
      throw err;
    }
  });
}

/** The roles a person saved or hid, newest first, each read as a summary; a closed one is left out. */
export function loadMarkedRoles(call: Call, kind: RoleMarkKind) {
  return call(async (opts) => {
    const { roleIds } = await callRoute(rolesMarked, { params: { kind } }, opts);
    const shown = roleIds.slice(0, MARKED_SHOWN);
    const found = await Promise.all(
      shown.map((roleId) => callRoute(rolesGet, { params: { roleId } }, opts)),
    );
    return {
      roles: found.flatMap((d) => (d.open && d.role !== null ? [d.role] : [])),
      more: roleIds.length - shown.length,
    };
  });
}

/**
 * The ids of the roles a person saved, so a result can show "Saved" with the way back. A failed
 * read is an empty set: the buttons then offer Save, and pressing it again changes nothing.
 */
export async function loadSavedRoleIds(call: Call): Promise<ReadonlySet<string>> {
  const res = await call((opts) => callRoute(rolesMarked, { params: { kind: 'saved' } }, opts));
  return res.ok ? new Set(res.value.roleIds) : new Set<string>();
}

/** A list reads this many roles at once; the rest is a count. */
export const MARKED_SHOWN = 25;

export function loadRole(call: Call, roleId: string) {
  return call((opts) => callRoute(rolesGet, { params: { roleId } }, opts));
}

const amount = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const amount2 = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Pay as the posting wrote it. A job without a figure says so; it is never a guess. */
export function rolePayText(pay: RoleSummary['pay']): string {
  if (pay === null || (pay.min === null && pay.max === null)) return 'Pay not given';
  const per = pay.period === 'hour' ? ' an hour' : pay.period === 'month' ? ' a month' : ' a year';
  const src = pay.original ?? pay;
  const fmt = pay.original === null ? amount : amount2;
  const cur = pay.currency === null ? '' : `${pay.currency} `;
  const { min, max } = src as { min: number | null; max: number | null };
  if (min !== null && max !== null)
    return min === max ? `${cur}${fmt(min)}${per}` : `${cur}${fmt(min)} to ${fmt(max)}${per}`;
  return min !== null ? `From ${cur}${fmt(min)}${per}` : `Up to ${cur}${fmt(max ?? 0)}${per}`;
}

/** "Listed 3 days ago", from the earliest listing over every copy. */
export function roleAgeText(firstListedAt: string, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - Date.parse(firstListedAt)) / 86_400_000));
  if (days === 0) return 'Listed today';
  return days === 1 ? 'Listed 1 day ago' : `Listed ${String(days)} days ago`;
}

export const SPONSORSHIP_TEXT: Record<RoleSummary['sponsorship'], string> = {
  stated_yes: 'The posting says it sponsors visas.',
  stated_no: 'The posting says it does not sponsor visas.',
  unknown: 'The posting does not say whether it sponsors visas.',
};

/** Where it is, at most five places, then remote. */
export function roleWhere(role: RoleSummary): string {
  const bits = [...role.locations];
  if (role.remoteType !== null) bits.push(SEARCH_REMOTE_LABEL[role.remoteType]);
  return bits.length === 0 ? 'Place not given' : bits.join(' · ');
}

/** The sentence for an empty result: which filter to loosen; the count is a real query or absent. */
export function loosenHint(q: JobSearchQuery): string {
  if (q.minPay !== undefined)
    return 'Try a lower pay: jobs without a stated pay are left out while a pay is set.';
  if (q.postedWithin !== undefined) return 'Try a longer time window.';
  if (q.sponsorship !== undefined) return 'Try turning the visa filter off.';
  if (q.remote !== undefined) return 'Try more work styles.';
  return 'Try fewer or different words.';
}

const LOOSEN_KEYS = ['minPay', 'postedWithin', 'sponsorship', 'remote', 'seniority'] as const;
export const LOOSEN_LABEL: Record<(typeof LOOSEN_KEYS)[number], string> = {
  minPay: 'Lowest pay',
  postedWithin: 'Posted within',
  sponsorship: 'Visa help',
  remote: 'Work style',
  seniority: 'Level',
};
/** A loosening counts up to this many jobs; more than that reads "at least". */
export const LOOSEN_COUNT_LIMIT = 50;

export interface LoosenOption {
  readonly key: (typeof LOOSEN_KEYS)[number];
  readonly label: string;
  /** Jobs that match once this filter is off; null when the count could not be read (no number is shown). */
  readonly count: number | null;
  /** True when there are more than `count`: shown as "at least N". */
  readonly more: boolean;
  /** The search with this filter off. */
  readonly query: JobSearchQuery;
}

/**
 * For an empty result: each filter that is on, with the number of jobs you would see without it. A
 * number is a real search with that filter removed, never an estimate; a search that fails gives the
 * option without a number, and a filter that would still give nothing is left out.
 */
export async function loosenOptions(call: Call, q: JobSearchQuery): Promise<LoosenOption[]> {
  const active = LOOSEN_KEYS.filter((k) => q[k] !== undefined);
  const found = await Promise.all(
    active.map(async (key): Promise<LoosenOption> => {
      const query = Object.fromEntries(
        Object.entries(q).filter(([k]) => k !== key && k !== 'cursor'),
      ) as JobSearchQuery;
      const res = await call((opts) =>
        callRoute(jobsSearch, { query: { ...query, limit: LOOSEN_COUNT_LIMIT } }, opts),
      );
      const base = { key, label: LOOSEN_LABEL[key], query };
      return res.ok
        ? { ...base, count: res.value.results.length, more: res.value.next !== null }
        : { ...base, count: null, more: false };
    }),
  );
  return found.filter((o) => o.count !== 0);
}

/** "12 jobs", "at least 50 jobs", or nothing when the count is unknown. */
export function loosenCountText(o: Pick<LoosenOption, 'count' | 'more'>): string {
  if (o.count === null) return '';
  const n = o.count === 1 ? '1 job' : `${String(o.count)} jobs`;
  return o.more ? `at least ${n}` : n;
}

/**
 * The address to put in an href: an https address, or null (T-962, watchdog condition). The API
 * already sends only https; this keeps a later API change from putting `javascript:` or `http:` in
 * a link on any screen, web or phone.
 */
export function safeLink(url: string | null): string | null {
  if (url === null) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.username === '' && u.password === '' ? u.href : null;
  } catch {
    return null;
  }
}
