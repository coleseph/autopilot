/**
 * Search across every job (T-961 part 3). The routes depend on `JobSearchPort`; this is its
 * Postgres implementation. Nothing here logs `q`.
 */
import {
  AppError,
  JOB_SEARCH_MAX_DEPTH,
  JOB_SEARCH_PAGE,
  RADIUS_KM,
  JobSearchCounts as JobSearchCountsSchema,
  type CareerStage,
  type JobSearchCaller,
  type JobSearchCounts,
  type JobSearchFilterInput,
  type JobSearchPort,
  type JobSearchQuery,
  type JobSearchResult,
  type RoleDetail,
} from '@autopilot/contracts';
import { stagePreferredKinds } from '@autopilot/core';
import {
  chosenCareerStage,
  countFacets,
  currentSearchSeq,
  hydrateRoles,
  placesWithin,
  roleHead,
  searchRoles,
  type RoleSearchInput,
  type SearchSort,
  type Tx,
} from '@autopilot/db';
import { KvUnavailableError, type KvStore } from '@autopilot/kv';
import { decodeCursor, encodeCursor, filterHash } from './cursor.js';

export interface JobSearchKeys {
  /** Signs cursors. */
  readonly cursor: Buffer;
  /** Keys the hash of a search (cursor binding; the counts cache key in part 4). */
  readonly filter: Buffer;
}

const sorted = <T extends string>(xs: readonly T[] | undefined): T[] | undefined =>
  xs === undefined || xs.length === 0 ? undefined : [...new Set(xs)].sort();

/** The search with its filters in one fixed shape: same search, same hash. */
function canonical(q: JobSearchFilterInput, sort: SearchSort, stageKinds: readonly string[] = []) {
  return {
    q: q.q ?? null,
    sort,
    title: sorted(q.title) ?? null,
    place: q.place ?? null,
    radiusKm: q.place === undefined ? null : (q.radiusKm ?? RADIUS_KM.default),
    remote: sorted(q.remote) ?? null,
    remoteCountry: sorted(q.remoteCountry) ?? null,
    minPay: q.minPay ?? null,
    payCurrency: q.minPay === undefined && sort !== 'pay' ? null : (q.payCurrency ?? 'USD'),
    seniority: sorted(q.seniority) ?? null,
    company: sorted(q.company) ?? null,
    tier: sorted(q.tier) ?? null,
    postedWithin: q.postedWithin ?? null,
    sponsorship: q.sponsorship ?? null,
    hideGhost: q.hideGhost === true,
    // Only when the order depends on the stage, so other searches keep their cursors.
    ...(stageKinds.length === 0 ? {} : { stage: stageKinds }),
  };
}

/** Filters that only make sense together. */
function checkFilters(q: JobSearchQuery): void {
  if (q.radiusKm !== undefined && q.place === undefined) {
    throw new AppError('invalid_request', 'A radius needs a place');
  }
  if (q.remoteCountry !== undefined && !(q.remote ?? []).includes('remote')) {
    throw new AppError('invalid_request', 'A remote country needs the remote filter');
  }
}

const BAD_CURSOR = 'The cursor is not valid for this search';

/** The query the database sees: only the filters that were given, nothing else. */
function toInput(
  q: JobSearchFilterInput,
  at: {
    sort: SearchSort;
    userId: string;
    hiddenBy?: string;
    now: Date;
    limit: number;
    asOf: number | undefined;
    stageKinds?: readonly string[];
    placeIds: string[] | undefined;
    after: RoleSearchInput['after'];
  },
): RoleSearchInput {
  return {
    sort: at.sort,
    now: at.now,
    limit: at.limit,
    ...(at.asOf === undefined ? {} : { asOf: at.asOf }),
    ...(q.q === undefined ? {} : { q: q.q }),
    ...(q.title === undefined ? {} : { titleIds: q.title }),
    ...(at.placeIds === undefined ? {} : { placeIds: at.placeIds }),
    ...(q.remote === undefined ? {} : { remote: q.remote }),
    ...(q.remoteCountry === undefined ? {} : { remoteCountries: q.remoteCountry }),
    ...(q.minPay === undefined ? {} : { minPay: q.minPay }),
    ...(q.minPay === undefined && at.sort !== 'pay' ? {} : { payCurrency: q.payCurrency ?? 'USD' }),
    ...(q.seniority === undefined ? {} : { seniority: q.seniority }),
    ...(q.company === undefined ? {} : { companyIds: q.company }),
    ...(q.tier === undefined ? {} : { tiers: q.tier }),
    ...(q.postedWithin === undefined ? {} : { postedWithinDays: q.postedWithin }),
    ...(q.sponsorship === undefined ? {} : { sponsorship: q.sponsorship }),
    ...(q.hideGhost === true ? { hideGhost: true } : {}),
    ...(at.sort === 'for_me' ? { userId: at.userId } : {}),
    ...(at.stageKinds === undefined || at.stageKinds.length === 0
      ? {}
      : { stageKinds: at.stageKinds }),
    ...(at.hiddenBy === undefined ? {} : { hiddenBy: at.hiddenBy }),
    ...(at.after === undefined ? {} : { after: at.after }),
  };
}

/** Where the previous page stopped, from a cursor that is ours, for this search and this person. */
function position(
  cursor: string,
  sort: SearchSort,
  fh: string,
  userId: string,
  keys: JobSearchKeys,
) {
  const c = decodeCursor(cursor, keys.cursor);
  if (c.sort !== sort || c.fh !== fh || (sort === 'for_me' && c.u !== userId)) {
    throw new AppError('invalid_request', BAD_CURSOR);
  }
  return { after: { key: c.key, roleId: c.id }, asOf: c.asOf, depth: c.depth };
}

const db = (c: JobSearchCaller): Tx => c.tx as Tx;

/** The gazetteer places inside the chosen radius; undefined when the search has no place. */
async function radiusPlaces(q: JobSearchFilterInput, caller: JobSearchCaller) {
  if (q.place === undefined) return undefined;
  const within = await placesWithin(db(caller), q.place, q.radiusKm ?? RADIUS_KM.default);
  if (within === null) throw new AppError('invalid_request', 'Unknown place');
  return within.ids;
}

/**
 * T-854 (Opus condition 3): browsing with no sort and no words is newest first, except that a person
 * who chose a stage sees the roles of the kinds that stage prefers first. Only their own choice counts:
 * nothing is inferred from a graduation year, and a person who asked for a sort gets that sort.
 */
async function stageOrder(
  q: JobSearchQuery,
  sort: SearchSort,
  caller: JobSearchCaller,
): Promise<readonly string[]> {
  if (sort !== 'newest' || q.sort !== undefined || q.q !== undefined) return [];
  const stage = await chosenCareerStage(db(caller), caller.userId);
  return stage === null ? [] : stagePreferredKinds(stage as CareerStage);
}

async function runSearch(
  keys: JobSearchKeys,
  now: Date,
  q: JobSearchQuery,
  caller: JobSearchCaller,
): Promise<JobSearchResult> {
  checkFilters(q);
  // Relevance needs a text query; browsing is newest first.
  const asked = q.sort ?? (q.q === undefined ? 'newest' : 'relevant');
  const sort: SearchSort = asked === 'relevant' && q.q === undefined ? 'newest' : asked;
  const stageKinds = await stageOrder(q, sort, caller);
  const fh = filterHash(canonical(q, sort, stageKinds), keys.filter);
  const at =
    q.cursor === undefined
      ? { after: undefined, asOf: await currentSearchSeq(db(caller)), depth: 0 }
      : position(q.cursor, sort, fh, caller.userId, keys);
  const limit = Math.min(q.limit ?? JOB_SEARCH_PAGE.default, JOB_SEARCH_MAX_DEPTH - at.depth);
  if (limit <= 0) return { results: [], next: null };

  const placeIds = await radiusPlaces(q, caller);
  const rows = await searchRoles(
    db(caller),
    toInput(q, {
      sort,
      userId: caller.userId,
      hiddenBy: caller.userId,
      now,
      limit: limit + 1,
      asOf: at.asOf,
      stageKinds,
      placeIds,
      after: at.after,
    }),
  );
  const page = rows.slice(0, limit);
  const views = await hydrateRoles(
    db(caller),
    page.map((r) => r.roleId),
  );
  const last = page[page.length - 1];
  const depth = at.depth + page.length;
  const results = page.flatMap((r) => views.get(r.roleId) ?? []);
  if (!(rows.length > limit && last !== undefined && depth < JOB_SEARCH_MAX_DEPTH)) {
    return { results, next: null };
  }
  const next = encodeCursor(
    {
      v: 1,
      sort,
      key: last.key,
      id: last.roleId,
      asOf: at.asOf,
      depth,
      fh,
      ...(sort === 'for_me' ? { u: caller.userId } : {}),
    },
    keys.cursor,
  );
  return { results, next };
}

async function roleDetail(roleId: string, caller: JobSearchCaller): Promise<RoleDetail | null> {
  const head = await roleHead(db(caller), roleId);
  if (head === null) return null;
  const view = head.open
    ? (await hydrateRoles(db(caller), [head.resolvedRoleId])).get(head.resolvedRoleId)
    : undefined;
  return {
    roleId: head.roleId,
    resolvedRoleId: head.resolvedRoleId,
    open: view !== undefined,
    role: view ?? null,
  };
}

/** Counts are not personal, so one cached answer serves everyone for 60 seconds (D8). */
const COUNTS_TTL_SECONDS = 60;

async function runCounts(
  keys: JobSearchKeys,
  now: Date,
  kv: KvStore | undefined,
  f: JobSearchFilterInput,
  caller: JobSearchCaller,
): Promise<JobSearchCounts> {
  if (f.radiusKm !== undefined && f.place === undefined) {
    throw new AppError('invalid_request', 'A radius needs a place');
  }
  // The key is a keyed hash: `q` is S1, so a plain hash of it would be a dictionary target.
  const key = `jobsearch:counts:${filterHash({ kind: 'counts', ...canonical(f, 'newest') }, keys.filter)}`;
  try {
    const hit = kv === undefined ? null : await kv.get(key);
    const parsed = hit === null ? null : JobSearchCountsSchema.safeParse(JSON.parse(hit));
    if (parsed?.success) return parsed.data;
  } catch {
    // A store outage or a bad entry is a miss: counting is only slower.
  }
  const placeIds = await radiusPlaces(f, caller);
  const facets = await countFacets(
    db(caller),
    toInput(f, {
      sort: 'newest',
      userId: caller.userId,
      now,
      limit: 1,
      asOf: undefined,
      placeIds,
      after: undefined,
    }),
  );
  const out: JobSearchCounts = { facets };
  try {
    await kv?.set(key, JSON.stringify(out), COUNTS_TTL_SECONDS);
  } catch (e) {
    if (!(e instanceof KvUnavailableError)) throw e;
  }
  return out;
}

export function createJobSearchService(
  keys: JobSearchKeys,
  now: () => Date = () => new Date(),
  kv?: KvStore,
): JobSearchPort {
  return {
    search: (q, caller) => runSearch(keys, now(), q, caller),
    role: (roleId, caller) => roleDetail(roleId, caller),
    counts: (f, caller) => runCounts(keys, now(), kv, f, caller),
  };
}
