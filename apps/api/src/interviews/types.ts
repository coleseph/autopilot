import type { InterviewItem } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface InterviewResult {
  readonly itemId: string;
  readonly status: InterviewItem['status'];
}

/** The seam routes use (T-506); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface InterviewsService {
  owns(tx: UserTx, userId: string, itemId: string): Promise<boolean>;
  list(tx: UserTx, userId: string): Promise<InterviewItem[]>;
  schedule(tx: UserTx, userId: string, itemId: string, scheduledAt: Date): Promise<InterviewResult>;
  thankYou(tx: UserTx, userId: string, itemId: string): Promise<InterviewResult>;
  dismiss(tx: UserTx, userId: string, itemId: string): Promise<InterviewResult>;
}
