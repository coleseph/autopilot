/**
 * T-824: empties one stage's queue. A run lists a window of waiting work, hands it out in units to a
 * few claimers side by side, and lists again until nothing is waiting, the time is up or the
 * scheduler aborts. The units are safe to run on several workers at once (each stage locks what it
 * takes), so a second process helps instead of repeating.
 *
 * One bad job never holds up the rest: a unit that fails is split in half until the job that breaks
 * it stands alone, and that one is set aside, however many such jobs lie side by side. A database or
 * provider that is down fails every unit, so a run gives up after MAX_FAILURES in a row that do not
 * speak of the data, and throws the last error.
 */
export interface DrainOptions<U> {
  /** Waiting work, already cut into units. Called again after each window. */
  readonly list: () => Promise<readonly U[]>;
  /** Does one unit in its own transaction and returns how many jobs it finished. */
  readonly process: (unit: U) => Promise<number>;
  /** Two smaller units, or null when the unit is one job. */
  readonly split: (unit: U) => readonly U[] | null;
  /** The job that fails on its own. */
  readonly setAside: (unit: U, error: unknown) => Promise<void>;
  /** Units worked on at the same time. */
  readonly width: number;
  readonly budgetMs: number;
  /** Failures in a row, other than a refusal of the data itself, that end the run; default 30. */
  readonly maxFailures?: number;
  readonly signal?: AbortSignal | undefined;
  readonly now?: () => number;
}

export interface DrainSummary {
  readonly done: number;
  readonly setAside: number;
  /** Why the last job was set aside. */
  readonly lastError?: unknown;
  /** False when the time ran out or the run was aborted with work left. */
  readonly drained: boolean;
}

const MAX_FAILURES = 30;

/** Two transactions met in a circle and Postgres ended this one: nothing is wrong with the jobs. */
const DEADLOCK = new Set(['40P01', '40001', '55P03']);
function pgCode(err: unknown): string | undefined {
  for (let e = err; e !== null && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/**
 * SQLSTATE classes in which Postgres refuses the data of one row: wrong cardinality or value, a
 * broken constraint, too large, or a trigger's own refusal. Everything else (no connection, no
 * resources, a shutdown, a missing right, a provider's error) would meet the next job as well.
 */
const isBadData = (err: unknown): boolean =>
  /^(?:21|22|23|54|P0)[0-9A-Z]{3}$/.test(pgCode(err) ?? '');

export const isDeadlock = (err: unknown): boolean => DEADLOCK.has(pgCode(err) ?? '');

export async function drain<U>(o: DrainOptions<U>): Promise<DrainSummary> {
  const now = o.now ?? Date.now;
  const deadline = now() + o.budgetMs;
  const stopped = () => o.signal?.aborted === true || now() >= deadline;
  let done = 0;
  let aside = 0;
  let failures = 0;
  let lastError: unknown;
  const end = (drained: boolean): DrainSummary => ({ done, setAside: aside, drained, lastError });
  /** What was listed for the last window, when that window moved nothing. */
  let held: string | undefined;
  for (;;) {
    const listed = await o.list();
    if (listed.length === 0) return end(true);
    if (held !== undefined && held === JSON.stringify(listed)) return end(true);
    const queue = [...listed];
    const before = done + aside;
    const worker = async (): Promise<void> => {
      for (let unit = queue.shift(); unit !== undefined && !stopped(); unit = queue.shift()) {
        try {
          // Read `done` after the wait: the other claimers add to it meanwhile.
          const finished = await o.process(unit);
          done += finished;
          failures = 0;
        } catch (err) {
          if (!isBadData(err)) failures += 1;
          if (failures > (o.maxFailures ?? MAX_FAILURES)) throw err;
          const halves = isDeadlock(err) ? [unit] : o.split(unit);
          if (halves === null) {
            await o.setAside(unit, err);
            aside += 1;
            lastError = err;
          } else queue.unshift(...halves);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, o.width) }, worker));
    if (stopped()) return end(false);
    // A window that moved nothing is either held by another worker or was listed before that worker
    // finished it. In the second case we held its locks for nothing meanwhile, the other worker may
    // have been refused the rest and stopped, and only we are left to take it. So list once more,
    // and end only when the same work still waits: then somebody else has it.
    held = done + aside === before ? JSON.stringify(listed) : undefined;
  }
}

/** Halves of a list, or null for a single item. */
export function halves<T>(items: readonly T[]): readonly (readonly T[])[] | null {
  if (items.length <= 1) return null;
  const mid = Math.ceil(items.length / 2);
  return [items.slice(0, mid), items.slice(mid)];
}

/** Lets other work of the process run between pieces of a long computation. */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Runs work one at a time per key, in the order asked for. The keys are taken all at once, so two
 * callers never wait on each other in a circle.
 */
export function keyedTurns(): <T>(keys: readonly string[], fn: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return async (keys, fn) => {
    const mine = Promise.all(keys.map((k) => tails.get(k) ?? Promise.resolve())).then(fn);
    const settled = mine.catch(() => undefined);
    for (const k of keys) tails.set(k, settled);
    try {
      return await mine;
    } finally {
      for (const k of keys) if (tails.get(k) === settled) tails.delete(k);
    }
  };
}
