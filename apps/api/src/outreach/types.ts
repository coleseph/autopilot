import type { ContactView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface AddContactBody {
  readonly name: string;
  readonly roleTitle?: string | undefined;
  readonly roleBucket?: ContactView['roleBucket'] | undefined;
  readonly email: string;
  readonly jobId?: string | undefined;
}

/** The seam outreach routes use (T-604); tests inject a fake. */
export interface OutreachService {
  list(tx: UserTx): Promise<ContactView[]>;
  add(
    tx: UserTx,
    userId: string,
    body: AddContactBody,
  ): Promise<'added' | 'duplicate' | 'cap' | 'suppressed'>;
  markSuppressed(tx: UserTx, userId: string, contactId: string): Promise<void>;
  /** The user starts an outreach run from their web session (T-604 part 9b). */
  startRun(tx: UserTx, userId: string): Promise<'queued' | 'busy' | 'daily_limit'>;
  /** Public recipient opt-out: identical outcome for known and unknown addresses. */
  optOut(email: string): Promise<void>;
}
