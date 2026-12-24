/**
 * T-728 D10 (AC 3): named waits. Each journey step waits on something the API reports. On timeout
 * the error names the step, the last value seen, and the outbox topics still pending, so a missing
 * consumer (for example no draft workflow) fails with "drafting" and "workflow.draft" in the text.
 */
import type { Pool } from 'pg';

export class StuckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StuckError';
  }
}

export interface Timing {
  readonly step: string;
  readonly ms: number;
}

export const timings: Timing[] = [];

/** Topic and status counts of undelivered outbox rows (ids and payloads are never read). */
export async function pendingOutbox(pool: Pool): Promise<string> {
  const { rows } = await pool.query<{
    topic: string;
    status: string;
    n: string;
    err: string | null;
  }>(
    `SELECT topic, status, count(*)::text AS n, max(last_error_code) AS err
       FROM outbox WHERE status <> 'delivered' GROUP BY topic, status ORDER BY topic`,
  );
  if (rows.length === 0) return 'none';
  return rows
    .map((r) => `${r.topic} (${r.status} x${r.n}${r.err === null ? '' : `, last error ${r.err}`})`)
    .join(', ');
}

export interface WaitOptions<T> {
  /** Polled until it returns `done: true`; `seen` describes the current state for the message. */
  readonly probe: () => Promise<{ done: boolean; seen: string; value?: T }>;
  readonly timeoutMs?: number;
  readonly everyMs?: number;
  readonly pool: Pool;
}

export async function waitFor<T>(step: string, opts: WaitOptions<T>): Promise<T | undefined> {
  const started = Date.now();
  const deadline = started + (opts.timeoutMs ?? 90_000);
  let seen = 'nothing yet';
  let lastError = '';
  for (;;) {
    try {
      const r = await opts.probe();
      seen = r.seen;
      if (r.done) {
        timings.push({ step, ms: Date.now() - started });
        return r.value;
      }
    } catch (err) {
      lastError = err instanceof Error ? `${err.name}: ${err.message}` : 'probe failed';
    }
    if (Date.now() > deadline) {
      const pending = await pendingOutbox(opts.pool).catch(() => 'unknown (database unreachable)');
      throw new StuckError(
        `stuck at "${step}" after ${String(Math.round((Date.now() - started) / 1000))} s: last seen ${seen}` +
          `${lastError === '' ? '' : `; last probe error ${lastError}`}; pending outbox: ${pending}`,
      );
    }
    await new Promise((r) => setTimeout(r, opts.everyMs ?? 500));
  }
}

/** Times a step that does not wait (a direct call). */
export async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const out = await run();
  timings.push({ step: name, ms: Date.now() - started });
  return out;
}
