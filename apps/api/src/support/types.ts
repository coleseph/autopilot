import type { SupportActivityItem, SupportGrant, SupportScope } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface SupportCtx {
  userId: string;
  traceId: string;
}

export interface CreateGrantInput {
  scopes: SupportScope[];
  duration: '1h' | '24h' | '72h';
  ticketRef?: string | undefined;
}

export interface ActivityQuery {
  before?: string | undefined;
  limit?: number | undefined;
}

/** The seam routes use (docs/design/T-512.md section 3); tests inject a fake, production uses createSupportService. */
export interface SupportService {
  owns(tx: UserTx, userId: string, grantId: string): Promise<boolean>;
  create(tx: UserTx, c: SupportCtx, input: CreateGrantInput, now: Date): Promise<SupportGrant>;
  list(tx: UserTx, userId: string, now: Date): Promise<SupportGrant[]>;
  revoke(tx: UserTx, c: SupportCtx, grantId: string, now: Date): Promise<SupportGrant>;
  activity(
    tx: UserTx,
    userId: string,
    q: ActivityQuery,
  ): Promise<{ items: SupportActivityItem[]; nextBefore: string | null }>;
}
