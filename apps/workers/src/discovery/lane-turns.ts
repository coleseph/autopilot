/**
 * One lane's turns between hosts, for the slots of one worker (T-823), and what its free slots
 * may skip asking (T-821).
 *
 * Fair turns: a host holds at most its share of the lane's slots, and a free slot goes first to a
 * host that holds none. One claim at a time per lane and worker, so two free slots never both
 * take the last turn of a host.
 *
 * Details (T-821 D5): a slot reads details only when its board claim found nothing, so lists come
 * first. One detail batch per host at a time is all a worker can use: a batch asks one posting
 * after another, which already takes the host's whole request rate, so a second batch would only
 * wait in the host's line. A host whose budget just deferred a batch is left alone until it opens.
 *
 * Asking once: every free slot of a lane would get the same answer from a claim, so after one
 * claim found nothing the others do not ask until something changed: the lane slept, a slot gave
 * a host back, or a listing queued details. Without this an idle lane asked once per slot on
 * every wake.
 */
import type { DetailBatch } from '@autopilot/db';
import {
  budgetFor,
  claimFairly,
  hostKeyOf,
  hostShare,
  HostTurns,
  type BoardRef,
  type ClaimFilter,
  type LaneSettings,
} from '@autopilot/sources';

export interface FairTurns {
  /** Claims one board for a free slot; the board's host then counts one slot until `done`. */
  claim(): Promise<BoardRef | undefined>;
  done(board: BoardRef): void;
  /**
   * Claims a detail batch for a slot that found no board. The batch's host counts one slot until
   * `doneHost`; `shortUntilMs` says the host's budget deferred the batch until then.
   */
  claimDetail(
    claim: (skipHosts: readonly string[]) => Promise<DetailBatch | null>,
    nowMs: number,
  ): Promise<DetailBatch | null>;
  doneHost(host: string, shortUntilMs?: number): void;
  /** The lane slept, or was woken: every question may be asked again. */
  woke(): void;
  /** When the first host whose budget deferred a batch opens again, if any is waiting. */
  opensAtMs(nowMs: number): number | undefined;
  /** A listing queued details. */
  queued(): void;
}

export function fairTurns(
  cfg: LaneSettings,
  claimBoards: (filter: ClaimFilter) => Promise<readonly BoardRef[]>,
): FairTurns {
  const turns = new HostTurns((host) => hostShare(cfg.slots, budgetFor(host)));
  let line: Promise<unknown> = Promise.resolve();
  const inLine = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = line.then(fn);
    line = next.catch(() => undefined);
    return next;
  };
  const dry = { boards: false, details: false };
  const ask = (): void => {
    dry.boards = false;
    dry.details = false;
  };
  const reading = new Set<string>();
  const short = new Map<string, number>();
  const closedHosts = (nowMs: number): string[] =>
    closed(nowMs, short, [...turns.full(), ...reading]);
  return {
    claim: () =>
      inLine(async () => {
        if (dry.boards) return undefined;
        const board = await claimFairly(turns, hostKeyOf, claimBoards);
        if (board === undefined) dry.boards = true;
        return board;
      }),
    done: (board) => {
      turns.give(hostKeyOf(board));
      dry.boards = false;
    },
    claimDetail: (claim, nowMs) =>
      inLine(async () => {
        if (dry.details) return null;
        const batch = await claim(closedHosts(nowMs));
        if (batch === null) {
          dry.details = true;
          return null;
        }
        turns.take(batch.board.hostKey);
        reading.add(batch.board.hostKey);
        return batch;
      }),
    doneHost: (host, shortUntilMs) => {
      turns.give(host);
      reading.delete(host);
      if (shortUntilMs !== undefined) short.set(host, shortUntilMs);
      ask();
    },
    woke: ask,
    opensAtMs: (nowMs) => {
      const later = [...short.values()].filter((until) => until > nowMs);
      return later.length === 0 ? undefined : Math.min(...later);
    },
    queued: () => {
      dry.details = false;
    },
  };
}

/** Hosts a detail claim skips: `busy` ones and those whose budget is still short at `nowMs`. */
function closed(nowMs: number, short: Map<string, number>, busy: readonly string[]): string[] {
  for (const [host, until] of short) if (until <= nowMs) short.delete(host);
  return [...new Set([...busy, ...short.keys()])].sort();
}
