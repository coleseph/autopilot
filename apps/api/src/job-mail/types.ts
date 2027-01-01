import type {
  ReplyAddress,
  JobMailCorrection,
  JobMailItem,
  JobMailText,
  JobMailSetup,
} from '@autopilot/contracts';

/** Employers' replies to an address of ours (T-1015). */
export interface JobMailService {
  /** `limit + 1` rows from `offset`, so that the route can tell whether a next page exists. Runs in the caller's RLS transaction. */
  list(
    tx: unknown,
    userId: string,
    page: { limit: number; offset: number },
  ): Promise<JobMailItem[]>;
  /** The text of one message for its owner; 404 when there is none to open. Opens its own transaction (KMS and S3 are I/O). */
  open(userId: string, id: string): Promise<JobMailText>;
  /** The person says a message's category was wrong; undoes the old move, applies the new one. 404 when it is not theirs. */
  correct(
    userId: string,
    id: string,
    category: JobMailCorrection,
  ): Promise<{ application: 'reverted' | 'moved' | 'kept' | 'none'; changed: boolean }>;
  /** The person's current choice and our addresses for them. */
  addressGet(userId: string): Promise<ReplyAddress>;
  /** Makes what the choice needs once, keeps the rule's targets in step, and saves the choice. */
  addressChoose(userId: string, choice: ReplyAddress['choice']): Promise<ReplyAddress>;
  /** "Send it to me": held messages go on. 429 past 200 a day. */
  release(userId: string, ids: readonly string[]): Promise<{ released: number }>;
  rejections(userId: string, mode: 'forward' | 'summary'): Promise<{ mode: 'forward' | 'summary' }>;
  resume(userId: string): Promise<{ resumed: true }>;
  /** T-1017: the set-up of Gmail forwarding, its confirmation code shown once. */
  setupGet(userId: string): Promise<JobMailSetup>;
  setupStart(userId: string): Promise<JobMailSetup>;
  setupShow(userId: string): Promise<{ code: string }>;
  /** "Send a test": one message to the +jobs address; 429 when sent less than a minute ago. */
  setupTest(userId: string): Promise<JobMailSetup>;
  /** The Gmail filter file for the person's +jobs address (T-501, T-1017). */
  filters(userId: string): Promise<{ fileName: 'mailFilters.xml'; xml: string }>;
}
