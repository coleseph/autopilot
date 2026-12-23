import type { InsightView, InsightsResponse } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam the insights routes use (T-724). Reads and decisions are scoped to the caller. */
export interface InsightsService {
  list(tx: UserTx, userId: string): Promise<InsightsResponse>;
  /** Marks a still-new suggestion as taken (`applied`) or hidden (`dismissed`); null when it is not theirs or already decided. */
  decide(
    tx: UserTx,
    userId: string,
    id: string,
    status: 'applied' | 'dismissed',
  ): Promise<Pick<InsightView, 'id' | 'status'> | null>;
}
