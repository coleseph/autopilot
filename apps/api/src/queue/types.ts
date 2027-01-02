import type {
  PostingReportReason,
  QueueItem,
  QueueSkipReason,
  ShelfItem,
  ShelfKind,
} from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

interface Window {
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
  /** T-962: Apply from a search result: the profile's match for the role, accepted as in the queue. */
  acceptRole(tx: UserTx, userId: string, profileId: string, roleId: string): Promise<AcceptView>;
  skip(tx: UserTx, userId: string, matchId: string, reason: QueueSkipReason): Promise<void>;
  /** T-852: kept jobs, or jobs skipped in the last 30 days. */
  shelf(tx: UserTx, userId: string, profileId: string, kind: ShelfKind): Promise<ShelfItem[]>;
  save(tx: UserTx, userId: string, matchId: string, saved: boolean): Promise<void>;
  unskip(tx: UserTx, userId: string, matchId: string): Promise<void>;
  /** True when the user has a match or an application for the posting (CO-16). */
  ownsJob(tx: UserTx, userId: string, jobId: string): Promise<boolean>;
  /**
   * Records the user's report of a posting, once per user per job, hides it from their queue and
   * audits it (CO-16, TM-DSC-02). `created` is false when they had already reported it.
   */
  reportPosting(
    tx: UserTx,
    userId: string,
    jobId: string,
    report: { readonly reason: PostingReportReason; readonly note?: string | undefined },
  ): Promise<{ readonly created: boolean }>;
}
