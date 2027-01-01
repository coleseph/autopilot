/**
 * The loop of the forwarder (T-1016 section 4): claim what is due, send each message once, at most
 * 5 at a time. A failure of one message is logged by class only and never stops the others; what it
 * left is found again when its lease ends. The oldest-due age is reported so that silence pages too.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { holdSilent, oldestDueSeconds, silentForwards, type DataAccess } from '@autopilot/db';
import { forwardOne, type Claimed, type ForwardConfig, type ForwardPorts } from '@autopilot/inbox';
import { sql } from 'drizzle-orm';

export const MAX_AT_ONCE = 5;

export interface LoopDeps {
  readonly data: Pick<DataAccess, 'withSystemTx' | 'withUserTx'>;
  readonly ports: ForwardPorts;
  readonly config: ForwardConfig;
  readonly trace: () => TraceOrigin;
  readonly log: {
    warn(msg: string, f?: Record<string, unknown>): void;
    info?(msg: string, f?: Record<string, unknown>): void;
  };
  /** T-1016 section 8: takes the asks for a bounce to a closed address; returns how many it took. */
  readonly bounce?: () => Promise<number>;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Runs one round inside a trace (withSystemTrace in the service); tests run it as is. */
  readonly scope?: <T>(fn: () => Promise<T>) => Promise<T>;
}

type ClaimRow = {
  user_id: string;
  message_id: string;
  object_key: string;
  form: 'whole' | 'text';
};

export async function claimDue(deps: LoopDeps, limit: number): Promise<Claimed[]> {
  const rows = await deps.data.withSystemTx(
    { scope: 'mail_forward', reason: 'claim mail that is due', trace: deps.trace() },
    async (tx) =>
      (await tx.execute<ClaimRow>(sql`SELECT * FROM app_mail_forward_claim(${limit})`)).rows,
  );
  return rows.map((r) => ({
    userId: r.user_id,
    messageId: r.message_id,
    objectKey: r.object_key,
    form: r.form,
  }));
}

/**
 * What SES accepted and never reported on for 26 hours is held as `unhandled` (section 4). The count is
 * logged as a warning, which the alarm on the log reads; no id or address is written.
 */
export async function sweepSilent(deps: LoopDeps): Promise<number> {
  const silent = await deps.data.withSystemTx(
    { scope: 'mail_forward', reason: 'find mail nobody reported on', trace: deps.trace() },
    (tx) => silentForwards(tx, 50),
  );
  let held = 0;
  for (const s of silent)
    if (await deps.data.withUserTx(s.userId, (tx) => holdSilent(tx, s.messageId))) held += 1;
  if (held > 0) deps.log.warn('forward silent', { outcome: 'unhandled', count: held });
  return held;
}

/** Above this many seconds the oldest due message pages (design section 9: 5 minutes). */
export const OVERDUE_SECONDS = 300;

/**
 * Once a minute: one line that says the loop is alive, and a warning when the oldest message that is due
 * has waited too long. Silence pages too (infra: a missing tick is breaching). Counts and seconds only.
 */
export async function reportDue(deps: LoopDeps): Promise<number> {
  const seconds = await deps.data.withSystemTx(
    { scope: 'mail_forward', reason: 'age of the oldest due message', trace: deps.trace() },
    (tx) => oldestDueSeconds(tx),
  );
  deps.log.info?.('forward tick', { outcome: 'ok', seconds });
  if (seconds > OVERDUE_SECONDS) deps.log.warn('forward overdue', { outcome: 'overdue', seconds });
  return seconds;
}

/** One round: claim, send. Returns how many were in hand. */
export const forwardRound = (deps: LoopDeps): Promise<number> =>
  (deps.scope ?? ((fn) => fn()))(() => round(deps));

async function round(deps: LoopDeps): Promise<number> {
  const claimed = await claimDue(deps, MAX_AT_ONCE);
  await Promise.all(
    claimed.map(async (c) => {
      try {
        await forwardOne(c, deps.ports, deps.config);
      } catch (err) {
        // Class only: an error may hold the address.
        deps.log.warn('forward failed', { outcome: err instanceof Error ? err.name : 'unknown' });
      }
    }),
  );
  return claimed.length;
}

export async function runForwarder(deps: LoopDeps, signal: AbortSignal): Promise<void> {
  let lastSweep = 0;
  while (!signal.aborted) {
    let n = 0;
    if (Date.now() - lastSweep >= 60_000) {
      lastSweep = Date.now();
      await (deps.scope ?? ((fn) => fn()))(async () => {
        await reportDue(deps);
        await sweepSilent(deps);
      }).catch((err: unknown) => {
        deps.log.warn('sweep failed', { outcome: err instanceof Error ? err.name : 'unknown' });
      });
    }
    try {
      n = await forwardRound(deps);
    } catch (err) {
      deps.log.warn('claim failed', { outcome: err instanceof Error ? err.name : 'unknown' });
    }
    if (deps.bounce !== undefined)
      n += await deps.bounce().catch((err: unknown) => {
        deps.log.warn('bounce failed', { outcome: err instanceof Error ? err.name : 'unknown' });
        return 0;
      });
    if (n === 0) await deps.sleep(2_000, signal);
  }
}
