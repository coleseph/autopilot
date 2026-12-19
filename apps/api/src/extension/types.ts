import type { ApplicationState, ExtensionOutcome } from '@autopilot/contracts';
import type { AtsAdapter, FillPlan, JsonFetcher } from '@autopilot/ats-core';
import type { KeyProvider } from '../answers/types';

/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface FillSessionResult {
  readonly applicationId: string;
  readonly ats: 'greenhouse' | 'lever' | 'ashby';
  readonly lane: 'auto' | 'one_tap' | 'manual' | null;
  readonly state: ApplicationState;
  readonly plan: FillPlan;
}

export interface OutcomeInput {
  readonly outcome: ExtensionOutcome;
  readonly filled: number;
  readonly needsYou: number;
  readonly issues: number;
}

/** The extension's API seam (T-408 §6); tests inject a fake. */
export interface ExtensionService {
  /** Resolves the page URL to the user's own application and builds its FillPlan. Opens its own transactions. */
  fillSession(userId: string, url: string): Promise<FillSessionResult>;
  /** Records what the extension saw on the page; `submitted` applies mark_submitted_manually. Opens its own transaction. */
  outcome(
    userId: string,
    applicationId: string,
    input: OutcomeInput,
  ): Promise<{ state: ApplicationState; changed: boolean }>;
  ownsApplication(tx: UserTx, userId: string, applicationId: string): Promise<boolean>;
  /** Undoes an extension-observed submit (409 when the window has closed). */
  undoObservedSubmit(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<{ state: ApplicationState }>;
  saveJob(
    tx: UserTx,
    userId: string,
    url: string,
    title: string,
  ): Promise<{ id: string; created: boolean }>;
}

export interface ExtensionServiceOptions {
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
  readonly keys: KeyProvider;
  /** Adapters whose pages the extension may fill (detect + fetchSchema). */
  readonly adapters: readonly Pick<AtsAdapter, 'ats' | 'detect' | 'fetchSchema'>[];
  /**
   * HTTP for a live schema read when none is stored. Leave unset to require a stored schema.
   * It must go through the route guard (fixture hosts outside prod; never a submit).
   */
  readonly http?: JsonFetcher;
  /** Accept loopback fixture URLs (T-007). Only outside prod. */
  readonly allowFixtureHosts: boolean;
}
