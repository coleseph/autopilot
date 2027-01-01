/** The count and the sample jobs of an answer, through the meter (T-863 D8). */
import {
  MAX_SAMPLE_JOBS,
  stageOf,
  stopCount,
  type StartAnswer,
  type StartCounts,
  type StartState,
} from '@autopilot/contracts';
import type { MeteredGuest, StartMeter } from './meter';
import type { StartSearch } from './search';

export type Tail = Pick<StartAnswer, 'count' | 'jobs'> & {
  /** The counts the words and the next question are made from; null when nothing was counted. */
  readonly counts: StartCounts | null;
};
export const NOT_COUNTED: Tail = {
  count: { is: 'not_counted' },
  jobs: { is: 'not_counted' },
  counts: null,
};
const refusal = (by: 'limit' | 'unavailable') => ({ is: 'refused', by }) as const;

export function createCounter(deps: {
  readonly meter: StartMeter;
  readonly search: StartSearch | null;
  readonly failed: (step: 'count' | 'jobs', err: unknown) => void;
}): (who: MeteredGuest, state: StartState) => Promise<Tail> {
  const { meter, search, failed } = deps;

  const sample = async (
    port: StartSearch,
    who: MeteredGuest,
    ids: readonly string[],
  ): Promise<Tail['jobs']> => {
    try {
      const permit = await meter.jobs(who, ids.slice(0, MAX_SAMPLE_JOBS));
      if ('refused' in permit) return refusal(permit.refused);
      return { is: 'ok', jobs: [...(await port.jobs(permit))] };
    } catch (err) {
      failed('jobs', err);
      return refusal('unavailable');
    }
  };

  /** The one way to a count. The facts are saved before this, so nothing that happens here loses one. */
  return async (who: MeteredGuest, state: StartState): Promise<Tail> => {
    if (stageOf(state.facts) !== 'can_count') return NOT_COUNTED;
    const none: Tail = {
      count: refusal('unavailable'),
      jobs: refusal('unavailable'),
      counts: null,
    };
    if (search === null) return none;
    try {
      const permit = await meter.count(who);
      if ('refused' in permit)
        return { count: refusal(permit.refused), jobs: refusal(permit.refused), counts: null };
      const found = await search.count(permit, state.facts);
      return {
        count: { is: 'ok', fits: stopCount(found.fits), depends: stopCount(found.depends) },
        jobs: await sample(search, who, found.sample),
        counts: found,
      };
    } catch (err) {
      failed('count', err);
      return none;
    }
  };
}
