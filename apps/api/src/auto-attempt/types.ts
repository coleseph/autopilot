import type { AutoAttemptResultBody, AutoBundle, AutoCheckClass } from '@autopilot/contracts';
import type { AtsAdapter } from '@autopilot/ats-core';
import type { KeyProvider } from '../answers/types';

/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export type IntentDecision =
  | { readonly allowed: true; readonly policyVersion: string }
  | {
      readonly allowed: false;
      readonly reason:
        | 'kill_switch'
        | 'lane_not_auto'
        | 'approval_not_covered'
        | 'not_ready'
        | 'passive_check_closed';
    };

/**
 * The Auto runner's API seam (T-409). Every method takes the raw `Authorization` header: the
 * one-time attempt token is the only credential, and a missing, malformed, replayed, expired or
 * wrong token all answer the same 401.
 */
export interface AutoAttemptService {
  bundle(authorization: string | undefined, traceId: string): Promise<AutoBundle>;
  /** `checkClass` is the kind of check the runner sees on the page it asks to click (T-1022). */
  submitIntent(
    authorization: string | undefined,
    checkClass: AutoCheckClass,
  ): Promise<IntentDecision>;
  result(authorization: string | undefined, body: AutoAttemptResultBody): Promise<void>;
}

/** A file the plan attaches, read from the clean bucket by the file service (owner only). */
export interface AttachedFile {
  readonly bytes: Uint8Array;
  readonly name: string;
  readonly mimeType: string;
}

/** What the send rules read (`gate.ts`). */
export interface SendGateOptions {
  /** Adapters whose pages may be filled. */
  readonly adapters: readonly Pick<AtsAdapter, 'ats' | 'detect'>[];
  /**
   * `feature_flags.auto_runner`, for loopback fixture targets only (tests and local dev, which
   * `allowFixtureHosts` gates). A live target never reads it: see `sendRouteAllows`.
   */
  autoAvailable(userId: string): Promise<boolean>;
  /**
   * T-1022: the invisible-check answer for a loopback fixture target, which has no T-959 row.
   * Read only on the fixture branch of `sendRoute`, which `allowFixtureHosts` gates and production
   * refuses; a live target's answer comes from `sendRouteAllows` and nowhere else. Absent, a
   * throw, or anything but `true` is closed.
   */
  fixturePassiveChecks?(userId: string): Promise<boolean>;
  /**
   * T-959: whether the signed-in user of `tx` may send automatically on this hiring system by this
   * channel's route, read fresh from the database switch. Required; a throw counts as closed.
   */
  sendRouteAllows(
    tx: UserTx,
    ats: 'greenhouse' | 'lever' | 'ashby',
  ): Promise<{ readonly allowed: boolean; readonly passiveChecks: boolean }>;
  /**
   * The global `auto.kill` switch (T-510). Required, and a throw counts as on: Auto never submits
   * when the switch cannot be read.
   */
  autoKilled(tx: UserTx): Promise<boolean>;
  /** Fixture hosts (tests, staging) are accepted as targets only when this is set. */
  readonly allowFixtureHosts?: boolean;
}

export interface AutoAttemptOptions extends SendGateOptions {
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
  readonly keys: KeyProvider;
  /** Reads a resume the plan attaches. Returns null for any file the user does not own. */
  readFile(userId: string, fileId: string): Promise<AttachedFile | null>;
  readonly now?: () => Date;
}
