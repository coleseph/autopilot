/**
 * The start page's count over the job database (T-865 D4, D5). The query runs as `autopilot_start_count`
 * and is given titles, place ids, states and two pay figures. What the visitor said about level, work
 * type or eligibility is used afterwards, in `countStart`, on the classes that come back. The classes
 * are kept for 60 seconds under a hash of what the query was given, so the cache key holds none of it
 * either. A cache that is down is a miss; the meter has charged the permit before this is asked.
 */
import { createHash } from 'node:crypto';
import { RADII_KM, type StartFacts, type Widening } from '@autopilot/contracts';
import { countStart, possibleWidenings, similarTitles, type StartClass } from '@autopilot/core';
import { countStartClasses, placesWithin, type DataAccessHandle } from '@autopilot/db';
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

const keyOf = (q: object): string =>
  `start-count:${createHash('sha256').update(JSON.stringify(q)).digest('hex')}`;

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
      const classes = await classesOf({
        titles: [...new Set([...mine, ...offered])].sort(),
        places,
        states: [...(facts.where?.value.states ?? [])].sort(),
        wish: facts.lowestPay ? yearlyPay(facts.lowestPay.value) : null,
        lowered: lower?.kind === 'lower_pay' ? yearlyPay(lower.pay) : null,
      });
      // The samples are part 3 (D6); until then there are none.
      return { ...countStart(classes, facts, widenings), sample: [] };
    },
    jobs: () => Promise.resolve([]),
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
