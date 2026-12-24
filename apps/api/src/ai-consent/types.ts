import type { AiConsentClient, AiConsentView, AiConsentWithdrawn } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** What `/v1/auth/me` reports about consent (T-924 D6). */
export interface AiConsentStatus {
  readonly ask: boolean;
  readonly answer: 'granted' | 'declined' | null;
  readonly version: number;
  readonly allowed: boolean;
}

/** The seam routes use; tests inject a fake, production uses createAiConsentService. All run in the caller's user transaction. */
export interface AiConsentService {
  view(tx: UserTx, userId: string): Promise<AiConsentView>;
  status(tx: UserTx, userId: string): Promise<AiConsentStatus>;
  /** Records the answer and its audit row together. A version other than the current one is a 409. */
  record(
    tx: UserTx,
    userId: string,
    input: {
      readonly answer: 'granted' | 'declined';
      readonly version: number;
      readonly client: AiConsentClient;
    },
  ): Promise<AiConsentView>;
  withdraw(tx: UserTx, userId: string, client: AiConsentClient): Promise<AiConsentWithdrawn>;
}
