import type { QueueItem, QueueSkipReason } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface Window {
  readonly day: number;
  readonly week: number;
}

export interface QueueView {
  readonly items: QueueItem[];
  readonly remaining: Window;
  readonly held: {
    matchId: string;
    reason: 'below_threshold' | 'company_cooldown' | 'company_diversity' | 'no_lane';
  }[];
}

export interface AcceptView {
  readonly applicationId: string;
  readonly lane: 'auto' | 'one_tap' | 'manual';
  readonly created: boolean;
  readonly remaining: Window;
}

/** The seam routes use (T-311); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface QueueService {
  ownsProfile(tx: UserTx, userId: string, profileId: string): Promise<boolean>;
  ownsMatch(tx: UserTx, userId: string, matchId: string): Promise<boolean>;
  list(tx: UserTx, userId: string, profileId: string, limit: number): Promise<QueueView>;
  accept(tx: UserTx, userId: string, matchId: string): Promise<AcceptView>;
  skip(tx: UserTx, userId: string, matchId: string, reason: QueueSkipReason): Promise<void>;
}
