/**
 * The start page's count over the job database (T-865 D4, D5). The query runs as `autopilot_start_count`
 * and is given titles, place ids, states and two pay figures. What the visitor said about level, work
 * type or eligibility is used afterwards, in `countStart`, on the classes that come back. The classes
 * are kept for 60 seconds under a hash of what the query was given, so the cache key holds none of it
 * either. A cache that is down is a miss; the meter has charged the permit before this is asked.
 */
import { createHash } from 'node:crypto';
import {
  MAX_SAMPLE_JOBS,
  RADII_KM,
  type StartFacts,
  type StartJob,
  type Widening,
} from '@autopilot/contracts';
import {
  countStart,
  fitsNow,
  possibleWidenings,
  similarTitles,
  type StartClass,
} from '@autopilot/core';
import {
  countStartClasses,
  placesWithin,
  startCandidates,
  startCards,
  type DataAccessHandle,
} from '@autopilot/db';
import { yearlyPay } from '@autopilot/contracts';
import type { KvStore } from '@autopilot/kv';
import { errorClassOf } from '@autopilot/observability';
import type { Logger } from '../deps';
import type { StartWordsHolder } from './lexicon-load';
import type { StartSearch, StartSearchResult } from './search';

const COUNT_CACHE_SECONDS = 60;
/** A folded answer past this is not kept; it is a few hundred lines in practice. */
const MAX_CACHED_BYTES = 200_000;

type Ring = { id: string; inside: boolean };

/** The circles as asked, and with the next radius when a widening offers it. */
async function circles(
  data: Pick<DataAccessHandle, 'withGlobalReadTx'>,
  facts: StartFacts,
  widenings: readonly Widening[],
): Promise<Ring[]> {
  const places = facts.where?.value.places ?? [];
  if (places.length === 0) return [];
  const wider = widenings.find((w) => w.kind === 'wider_radius');
  const out = new Map<string, boolean>();
  await data.withGlobalReadTx(async (tx) => {
    for (const p of places) {
      const inner = await placesWithin(tx, p.placeId, p.radiusKm);
      for (const id of inner?.ids ?? []) out.set(id, true);
      if (wider?.kind === 'wider_radius' && RADII_KM.includes(wider.radiusKm)) {
        const outer = await placesWithin(tx, p.placeId, wider.radiusKm);
        for (const id of outer?.ids ?? []) if (!out.has(id)) out.set(id, false);
      }
    }
  });
  return [...out].map(([id, inside]) => ({ id, inside }));
}

/** The newest roles looked at for the samples, and how many when fewer than five of them fit (D6). */
const FIRST_LOOK = 200;
const SECOND_LOOK = 1_000;

type CountQuery = Parameters<typeof countStartClasses>[1];
type Cards = Awaited<ReturnType<typeof startCards>>;

/** Up to five cards, one for each company, newest first; `ids` are in that order already. */
function distinctCompanies(cards: Cards): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of cards) {
    const company = c.company.trim().toLowerCase();
    if (seen.has(company)) continue;
    seen.add(company);
    out.push(c.id);
    if (out.length === MAX_SAMPLE_JOBS) break;
  }
  return out;
}

const toJob = (c: Cards[number]): StartJob => ({
  id: c.id,
  title: c.title,
  company: c.company,
  place: c.place,
  pay:
    c.payMin === null && c.payMax === null
      ? null
      : { min: c.payMin, max: c.payMax, period: 'year' },
  postedAt: c.postedAt,
});

const keyOf = (q: object): string =>
  `start-count:${createHash('sha256').update(JSON.stringify(q)).digest('hex')}`;

/** The ids of up to five jobs that fit, from different companies, newest first (D6). */
async function samples(
  data: Pick<DataAccessHandle, 'withStartCountTx'>,
  query: CountQuery,
  facts: StartFacts,
  widenings: readonly Widening[],
): Promise<string[]> {
  return data.withStartCountTx(async (tx) => {
    let picked: string[] = [];
    for (const look of [FIRST_LOOK, SECOND_LOOK]) {
      const found = await startCandidates(tx, query, look);
      const ids = found.filter((c) => fitsNow(c.role, facts, widenings)).map((c) => c.roleId);
      picked = distinctCompanies(await startCards(tx, ids));
      if (picked.length === MAX_SAMPLE_JOBS || found.length < look) break;
    }
    return picked;
  });
}

function createStartSearch(deps: {
  readonly data: Pick<DataAccessHandle, 'withGlobalReadTx' | 'withStartCountTx'>;
  readonly kv: KvStore;
  readonly words: StartWordsHolder;
  /** Told, with a code and no text, when the key store cannot be used. */
  readonly cacheFailed: (err: unknown) => void;
}): StartSearch {
  const { data, kv } = deps;

  async function classesOf(query: Parameters<typeof countStartClasses>[1]): Promise<StartClass[]> {
    const key = keyOf(query);
    try {
      const hit = await kv.get(key);
      if (hit !== null) return JSON.parse(hit) as StartClass[];
    } catch (err) {
      deps.cacheFailed(err);
    }
    const classes = await data.withStartCountTx((tx) => countStartClasses(tx, query));
    const text = JSON.stringify(classes);
    if (text.length <= MAX_CACHED_BYTES)
      await kv.set(key, text, COUNT_CACHE_SECONDS).catch((err: unknown) => {
        deps.cacheFailed(err);
      });
    return classes;
  }

  return {
    async count(_permit, facts): Promise<StartSearchResult> {
      const mine = facts.titles?.value ?? [];
      const lists = await deps.words.get();
      const similar = lists === null ? [] : similarTitles(lists.lexicon, mine);
      const widenings = possibleWidenings(facts, similar);
      const offered = widenings.flatMap((w) => (w.kind === 'similar_titles' ? w.titles : []));
      const lower = widenings.find((w) => w.kind === 'lower_pay');
      const places = (await circles(data, facts, widenings)).sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      const query: CountQuery = {
        titles: [...new Set([...mine, ...offered])].sort(),
        places,
        states: [...(facts.where?.value.states ?? [])].sort(),
        wish: facts.lowestPay ? yearlyPay(facts.lowestPay.value) : null,
        lowered: lower?.kind === 'lower_pay' ? yearlyPay(lower.pay) : null,
      };
      const counts = countStart(await classesOf(query), facts, widenings);
      const sample = counts.fits > 0 ? await samples(data, query, facts, widenings) : [];
      return { ...counts, sample };
    },
    async jobs(permit): Promise<readonly StartJob[]> {
      return (await data.withStartCountTx((tx) => startCards(tx, permit.ids))).map(toJob);
    },
  };
}

/** The count for `buildStart`: over the real database, with a cache failure logged by its class. */
export function databaseSearch(deps: {
  readonly data: Pick<DataAccessHandle, 'withGlobalReadTx' | 'withStartCountTx'>;
  readonly kv: KvStore;
  readonly logger: Logger;
}): (words: StartWordsHolder) => StartSearch {
  return (words) =>
    createStartSearch({
      data: deps.data,
      kv: deps.kv,
      words,
      cacheFailed: (err) => {
        deps.logger.warn(
          { event: 'start.cache_failed', error: errorClassOf(err) },
          'start cache failed',
        );
      },
    });
}
