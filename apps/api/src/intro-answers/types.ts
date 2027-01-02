import type { IntroAnswersView, IntroRequestView, IntroVersionView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

interface IntroRequestBody {
  readonly kind: IntroRequestView['kind'];
  readonly profileKey: string;
  readonly jobId?: string | undefined;
  readonly ownWords: readonly string[];
}

/** The seam the introduction routes use (T-846); tests inject a fake. Every call runs in the user's RLS transaction. */
export interface IntroAnswersService {
  owns(tx: UserTx, userId: string, versionId: string): Promise<boolean>;
  list(tx: UserTx, userId: string): Promise<IntroAnswersView>;
  request(tx: UserTx, userId: string, body: IntroRequestBody): Promise<IntroRequestView>;
  edit(tx: UserTx, userId: string, versionId: string, text: string): Promise<IntroVersionView>;
  delete(tx: UserTx, userId: string, versionId: string): Promise<void>;
  /** Removes a finished request from the list; a request still being written is refused. */
  dismiss(tx: UserTx, userId: string, requestId: string): Promise<void>;
}
