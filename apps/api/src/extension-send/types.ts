import type {
  AutoBundle,
  EXTENSION_SEND_IDLE,
  ExtensionPageFacts,
  ExtensionSendOutcome,
  ExtensionSendRefusal,
} from '@autopilot/contracts';
import type { Deployment, GuardLogger } from '@autopilot/ats-core';
import type { AutoAttemptOptions } from '../auto-attempt/types';

/** The paired browser that calls: both ids come from its access token, never from the body. */
export interface PairedBrowser {
  readonly userId: string;
  readonly pairingId: string;
}

export type NextAnswer =
  | { readonly attempt: AutoBundle & { readonly token: string } }
  | { readonly idle: (typeof EXTENSION_SEND_IDLE)[number] };
export type PermitAnswer =
  | { readonly permit: string; readonly expiresAt: string; readonly env: string }
  | { readonly refused: ExtensionSendRefusal };
export type RedeemAnswer = { readonly go: true } | { readonly refused: ExtensionSendRefusal };

/** The send steps of the paired browser (T-957). A credential that does not fit is one 401. */
export interface ExtensionSendService {
  next(who: PairedBrowser, traceId: string): Promise<NextAnswer>;
  permit(
    who: PairedBrowser,
    req: { readonly token: string; readonly page: ExtensionPageFacts },
    traceId: string,
  ): Promise<PermitAnswer>;
  redeem(
    who: PairedBrowser,
    req: { readonly token: string; readonly permit: string; readonly page: ExtensionPageFacts },
    traceId: string,
  ): Promise<RedeemAnswer>;
  result(
    who: PairedBrowser,
    req: { readonly token: string; readonly outcome: ExtensionSendOutcome },
  ): Promise<void>;
}

/** `sendRouteAllows` reads the extension route here. */
export interface ExtensionSendOptions extends AutoAttemptOptions {
  /** SubmitGate's view of where this runs. Defaults to the process, as in the runner. */
  readonly deployment?: Deployment;
  readonly guardLogger?: GuardLogger;
}
