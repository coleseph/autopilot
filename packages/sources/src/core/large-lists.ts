/**
 * How many large lists one process reads at once (found by the T-832 crawl rehearsal, bounded on
 * review of the fix). A list over the fetcher's ordinary limit is held several times over while it
 * is read: as chunks, as one buffer, as a string and as parsed objects. Sixteen such lists at once
 * are more than a crawl worker's memory, so only LARGE_LISTS_AT_ONCE may be past the ordinary limit
 * at any moment, from that byte until the connector has built the postings.
 *
 * A read learns that it is large only while the body arrives. If no place is free then, the read
 * ends there, waits in line without a request open (so its 15 seconds do not run), and asks again
 * once it holds a place. A refresh that is abandoned while it waits is given back with a due time,
 * like one abandoned in a host's line: never a failure of the board.
 */
import type { DiscoveryClient } from './connector.js';
import { ABANDONED_RETRY_MS, HostBudgetExhausted } from './politeness.js';

export const LARGE_LISTS_AT_ONCE = 2;

/** The read passed the ordinary limit while every place was taken. Never leaves this module. */
class LargeListBusy extends Error {
  constructor() {
    super('every place for a large list is taken');
    this.name = 'LargeListBusy';
  }
}

export class ListPlaces {
  private taken = 0;
  private readonly line: (() => void)[] = [];

  constructor(private readonly size: number) {}

  get held(): number {
    return this.taken;
  }

  tryTake(): boolean {
    if (this.taken >= this.size) return false;
    this.taken += 1;
    return true;
  }

  /** Resolves holding a place; rejects, holding none, when the signal aborts first. */
  wait(signal: AbortSignal | undefined, left: () => Error): Promise<void> {
    if (signal?.aborted === true) return Promise.reject(left());
    if (this.tryTake()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const granted = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = (): void => {
        this.line.splice(this.line.indexOf(granted), 1);
        reject(left());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.line.push(granted);
    });
  }

  /** Gives a place to the first in line, or frees it. */
  release(): void {
    const next = this.line.shift();
    if (next === undefined) this.taken -= 1;
    else next();
  }
}

export const largeListPlaces = new ListPlaces(LARGE_LISTS_AT_ONCE);

/**
 * Runs a connector's list read under the bound. `read` gets the `onLarge` to send with its request
 * and returns the built postings; the place, if the list needed one, is held until it returns.
 */
export async function readLargeList<T>(
  client: Pick<DiscoveryClient, 'deadlineAtMs'>,
  signal: AbortSignal | undefined,
  read: (onLarge: () => void) => Promise<T>,
  places: ListPlaces = largeListPlaces,
): Promise<T> {
  let holds = false;
  try {
    try {
      return await read(() => {
        if (holds) return;
        if (!places.tryTake()) throw new LargeListBusy();
        holds = true;
      });
    } catch (err) {
      if (!(err instanceof LargeListBusy)) throw err;
    }
    const base = client.deadlineAtMs ?? Date.now();
    await places.wait(signal, () => new HostBudgetExhausted('waiting', base + ABANDONED_RETRY_MS));
    holds = true;
    return await read(() => undefined);
  } finally {
    if (holds) places.release();
  }
}
