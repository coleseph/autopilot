/**
 * The side panel's send approval line and stop button (T-955 part 3, docs/design/T-955.md section 7).
 * The extension may read the status and withdraw, and nothing else: nothing in the extension can ever
 * turn automatic sending on, widen it or narrow it (the API refuses those for this audience). The
 * panel gets a small enum, never the scope. Stopping needs no step-up and takes effect at once.
 */
import { ApiError, sendApprovalGet, sendApprovalWithdraw } from '@autopilot/contracts';
import { ExtensionOutdatedError, type AuthedApi } from './api.js';
import { NotPairedError } from './tokens.js';

type SendingError = 'not_paired' | 'outdated' | 'failed';

/** `on`: sending is automatic. `paused`: the wording moved and needs reading on the web. `off`: the person reviews each one. */
type SendingReply =
  | {
      readonly sending: 'on' | 'paused' | 'off';
      /** This browser is sending an application at this moment (T-957). */
      readonly now?: true;
    }
  | { readonly error: SendingError };
type StopReply =
  | { readonly stopped: true; readonly alreadySending: number }
  | { readonly stopped: false; readonly error: SendingError | 'nothing_active' };

export interface SendingController {
  status(): Promise<SendingReply>;
  stop(): Promise<StopReply>;
}

const errorOf = (err: unknown): SendingError =>
  err instanceof NotPairedError
    ? 'not_paired'
    : err instanceof ExtensionOutdatedError
      ? 'outdated'
      : 'failed';

export function createSendingController(deps: {
  readonly api: AuthedApi;
  /** The send worker has an application in its tab. */
  readonly busy: () => boolean;
}): SendingController {
  return {
    async status() {
      try {
        const v = await deps.api.call(sendApprovalGet);
        const a = v.approval;
        const now = deps.busy() ? { now: true as const } : {};
        if (a === null || a.status !== 'active') return { sending: 'off', ...now };
        return { sending: a.textVersion >= v.version ? 'on' : 'paused', ...now };
      } catch (err) {
        return { error: errorOf(err) };
      }
    },
    async stop() {
      try {
        // No `client`: the route's client is for web, ios and android only; the extension names none.
        const r = await deps.api.call(sendApprovalWithdraw, { query: {} });
        return { stopped: true, alreadySending: Math.min(r.alreadySending, 1000) };
      } catch (err) {
        // Nothing active to stop is 404: sending is already off, which is what the person wanted.
        if (err instanceof ApiError && err.status === 404)
          return { stopped: false, error: 'nothing_active' };
        return { stopped: false, error: errorOf(err) };
      }
    },
  };
}
