import type { NeedsYouAction, NeedsYouItem, NeedsYouOutcome } from '@autopilot/contracts';
import type { PageRequest } from '../routing/paging';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface ResolveBody {
  readonly action: NeedsYouAction;
  readonly text?: string | undefined;
  readonly save?: boolean | undefined;
  readonly reuseEverywhere?: boolean | undefined;
  readonly intentKey?: string | undefined;
}

export interface ResolveView {
  readonly itemId: string;
  readonly applicationId: string;
  readonly resolution: 'answered_saved' | 'answered_once' | 'done' | 'withdrawn';
  readonly outcome: NeedsYouOutcome;
}

/** The seam routes use (T-410); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface NeedsYouService {
  owns(tx: UserTx, userId: string, itemId: string): Promise<boolean>;
  /** Up to `page.limit + 1` rows from `page.offset`; the route trims and makes the cursor. */
  list(tx: UserTx, userId: string, page: PageRequest): Promise<NeedsYouItem[]>;
  resolve(tx: UserTx, userId: string, itemId: string, body: ResolveBody): Promise<ResolveView>;
}
