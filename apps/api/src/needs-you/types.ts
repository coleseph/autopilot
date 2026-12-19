import type { NeedsYouAction, NeedsYouItem, NeedsYouOutcome } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface ResolveBody {
  readonly action: NeedsYouAction;
  readonly text?: string | undefined;
  readonly save?: boolean | undefined;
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
  list(tx: UserTx, userId: string): Promise<NeedsYouItem[]>;
  resolve(tx: UserTx, userId: string, itemId: string, body: ResolveBody): Promise<ResolveView>;
}
