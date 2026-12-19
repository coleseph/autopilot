import type { SupportActivityItem, SupportGrant, SupportScope } from '@autopilot/contracts';
import type { PageRequest } from '../routing/paging';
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
  /** Up to `page.limit + 1` rows from `page.offset`; the route trims and makes the cursor. */
  list(tx: UserTx, userId: string, now: Date, page: PageRequest): Promise<SupportGrant[]>;
  revoke(tx: UserTx, c: SupportCtx, grantId: string, now: Date): Promise<SupportGrant>;
  activity(
    tx: UserTx,
    userId: string,
    q: ActivityQuery,
  ): Promise<{ items: SupportActivityItem[]; nextBefore: string | null }>;
}
