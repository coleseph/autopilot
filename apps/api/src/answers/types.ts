import type { AnswerItem } from '@autopilot/contracts';
import type { UserKey } from '@autopilot/crypto';
import type { PageRequest } from '../routing/paging';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface SelfIdQuestionView {
  intentKey: string;
  label: string;
  explanation: string;
  multi: boolean;
  required: boolean;
  options: { id: string; label: string }[];
  answered: boolean;
}

/** Where the service gets a user's data key. Called before any transaction (KMS is I/O). */
export interface KeyProvider {
  get(userId: string): Promise<UserKey>;
}

/** The seam routes use; tests inject a fake. S3 answers never come back from list or status. */
export interface AnswersService {
  /** Up to `page.limit + 1` rows from `page.offset`; the route trims and makes the cursor. */
  list(tx: UserTx, userId: string, page: PageRequest): Promise<AnswerItem[]>;
  put(tx: UserTx, userId: string, intentKey: string, value: string): Promise<AnswerItem>;
  selfIdStatus(
    tx: UserTx,
    userId: string,
  ): Promise<{ questions: SelfIdQuestionView[]; complete: boolean }>;
  /** Decrypts one S3 answer. The caller has already passed step-up. Writes an audit event. */
  selfIdGet(userId: string, intentKey: string): Promise<string[]>;
  /** Encrypts and stores one S3 answer. Writes an audit event. */
  selfIdPut(userId: string, intentKey: string, choices: string[]): Promise<void>;
  /** True when every required self-ID question has an answer (declining counts). For T-208. */
  selfIdComplete(tx: UserTx, userId: string): Promise<boolean>;
}
