/**
 * Fair turns between hosts inside one lane (T-823, F-49). A lane's slots are shared by every host
 * of the lane, so without a rule the host with the most due boards takes them all and waits on its
 * own request budget while the others are never read. Two rules, per worker:
 *
 * 1. A host holds at most its share of the lane's slots. The share is what its request budget can
 *    feed; more slots would only wait in the host's line.
 * 2. A free slot goes first to a host that holds none.
 */
import type { HostBudget } from './host-budget.js';

/** A slot serves a host's budget for about this long per board: one list request and its wait. */
const SLOT_SECONDS = 2;

/**
 * How many of a lane's slots one host may hold: its request rate over two seconds, at least one
 * and at most half the lane, so no single host can fill a lane.
 */
export function hostShare(slots: number, budget: HostBudget): number {
  const perSecond = (budget.perWindow / budget.windowMs) * 1000;
  const most = Math.max(1, Math.floor(slots / 2));
  return Math.min(most, Math.max(1, Math.ceil(perSecond * SLOT_SECONDS)));
}

/** Which hosts a lane's slots of this worker are working on right now. */
export class HostTurns {
  private readonly active = new Map<string, number>();

  constructor(private readonly shareOf: (host: string) => number) {}

  /** A slot started a board of `host`. */
  take(host: string): void {
    this.active.set(host, (this.active.get(host) ?? 0) + 1);
  }

  /** The slot is done with its board. */
  give(host: string): void {
    const n = (this.active.get(host) ?? 0) - 1;
    if (n > 0) this.active.set(host, n);
    else this.active.delete(host);
  }

  /** Hosts with at least one slot: a free slot looks for a board of any other host first. */
  busy(): string[] {
    return [...this.active.keys()].sort();
  }

  /** Hosts at their share: no slot takes another board of these. */
  full(): string[] {
    return [...this.active.entries()]
      .filter(([host, n]) => n >= this.shareOf(host))
      .map(([host]) => host)
      .sort();
  }
}

/** What a claim may be told to leave alone (T-823). */
export interface ClaimFilter {
  /** Boards of these hosts are not claimed. */
  readonly skipHosts?: readonly string[] | undefined;
}

/**
 * Claims one board for a free slot by the two rules above: first from a host that holds no slot,
 * then from any host below its share. `claim` is the store's claim of one board.
 */
export async function claimFairly<B>(
  turns: HostTurns,
  hostOf: (board: B) => string,
  claim: (filter: ClaimFilter) => Promise<readonly B[]>,
): Promise<B | undefined> {
  const busy = turns.busy();
  let [board] = busy.length === 0 ? [] : await claim({ skipHosts: busy });
  if (board === undefined) [board] = await claim({ skipHosts: turns.full() });
  if (board !== undefined) turns.take(hostOf(board));
  return board;
}
