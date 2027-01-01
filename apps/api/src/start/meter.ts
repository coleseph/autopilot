/**
 * What a visitor without an account may ask of the job database (T-863 D8). This is the only code that
 * counts, and the count port takes a permit that only this code can make, so no way of asking
 * (message, answer, panel, form) can go round it. Reading, saving, clearing, signing up and the claim
 * never come here.
 */
import type { KvStore } from '@autopilot/kv';
import { KvUnavailableError } from '@autopilot/kv';
import { z } from 'zod';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const limit = (dflt: number) => z.number().int().min(0).max(100_000).default(dflt);
/** Doc 21 section 5. T-874 may change them without a release. */
export const StartLimits = z.strictObject({
  /** Typed messages per visitor in 24 hours; past it rules read the message. */
  messages: limit(20),
  counts: limit(60),
  /** Per address in an hour: a campus or a career fair shares one. */
  addressCounts: limit(600),
  /** Different jobs. The same job again is free. */
  jobs: limit(25),
  addressJobs: limit(250),
});
export type StartLimits = z.infer<typeof StartLimits>;

declare const permitted: unique symbol;
/** One count that has been charged. */
export interface CountPermit {
  readonly [permitted]: 'count';
}
/** The jobs that may be shown, in the order asked for. */
export interface JobsPermit {
  readonly [permitted]: 'jobs';
  readonly ids: readonly string[];
}

export interface MeteredGuest {
  readonly id: string;
  /** Null without a signed address: then no count and no jobs. */
  readonly address: string | null;
}

interface Refusal {
  readonly refused: 'limit' | 'unavailable';
}

export interface StartMeter {
  /** False: past the limit, so rules read the message (T-866). A store that is down counts as past it. */
  message(guest: MeteredGuest): Promise<boolean>;
  count(guest: MeteredGuest): Promise<CountPermit | Refusal>;
  jobs(guest: MeteredGuest, ids: readonly string[]): Promise<JobsPermit | Refusal>;
}

export function createStartMeter(kv: KvStore, limits: StartLimits): StartMeter {
  const under = async (key: string, max: number, windowMs: number): Promise<boolean> =>
    max > 0 && (await kv.hit(key, windowMs)).count <= max;

  const guarded = async <T>(
    guest: MeteredGuest,
    run: (address: string) => Promise<T | Refusal>,
  ) => {
    if (guest.address === null) return { refused: 'unavailable' } as const;
    try {
      return await run(guest.address);
    } catch (err) {
      if (err instanceof KvUnavailableError) return { refused: 'unavailable' } as const;
      throw err;
    }
  };

  return {
    message: (guest) =>
      under(`start-messages:${guest.id}`, limits.messages, DAY_MS).catch(() => false),

    // The visitor first: a refusal by the address leaves the visitor's own number charged, which is
    // the safe way round.
    count: (guest) =>
      guarded<CountPermit>(guest, async (address) =>
        (await under(`start-counts:${guest.id}`, limits.counts, DAY_MS)) &&
        (await under(`start-counts-address:${address}`, limits.addressCounts, HOUR_MS))
          ? ({} as CountPermit)
          : { refused: 'limit' },
      ),

    jobs: (guest, ids) =>
      guarded<JobsPermit>(guest, async (address) => {
        const own = await kv.claimMembers(`start-jobs:${guest.id}`, ids, limits.jobs, DAY_MS);
        const shown =
          own.length === 0
            ? own
            : await kv.claimMembers(
                `start-jobs-address:${address}`,
                own,
                limits.addressJobs,
                HOUR_MS,
              );
        return shown.length === 0 && ids.length > 0
          ? { refused: 'limit' }
          : ({ ids: shown } as unknown as JobsPermit);
      }),
  };
}
