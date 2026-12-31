/**
 * The send check of the browser route (T-957, docs/design/T-957.md section 4). `next`, the permit
 * and the redemption read everything fresh. The shared rules of an automatic send are in
 * `auto-attempt/gate.ts`; this file adds what only a browser has, the page in front of it, and puts
 * SubmitGate last, so a browser send passes the same gate as a send from the runner.
 */
import {
  createSubmitGate,
  currentDeployment,
  type Deployment,
  type SubmitGate,
} from '@autopilot/ats-core';
import type {
  ExtensionPageFacts,
  ExtensionSendRefusal,
  TransitionReason,
} from '@autopilot/contracts';
import type { UserKey } from '@autopilot/crypto';
import { applyTransition, underPath, type Tx } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { decideSend, killed, type LoadedApplication } from '../auto-attempt/gate';
import type { ExtensionSendOptions } from './types';

type SendCheck =
  | { readonly send: true; readonly approvalId: string; readonly app: LoadedApplication }
  | { readonly send: false; readonly reason: ExtensionSendRefusal };

/** Lower-case host with port, and the path: what a permit is bound to. */
export function pageOf(raw: string): { readonly host: string; readonly path: string } {
  const url = new URL(raw);
  return { host: url.host.toLowerCase(), path: url.pathname };
}

/** The page rules, strictest first. `page_error` text on the page alone does not stop a send. */
function pageRefusal(
  page: ExtensionPageFacts,
  applyUrl: string,
  passiveChecks: boolean,
): ExtensionSendRefusal | null {
  const [here, form] = [pageOf(page.url), pageOf(applyUrl)];
  if (here.host !== form.host || !underPath(here.path, form.path)) return 'page_changed';
  if (page.checkClass === 'interactive') return 'interactive_check';
  if (page.checkClass === 'passive' && !passiveChecks) return 'passive_check_closed';
  if (page.signedIn) return 'account_signed_in';
  if (page.issueKinds.some((k) => k !== 'page_error')) return 'page_not_ready';
  return null;
}

/**
 * A page this browser cannot send goes to the person's one click, or it would be opened again every
 * minute. A closed switch is not the page's fault and moves nothing (section 4, last paragraph).
 */
const TO_ONE_CLICK: Partial<Record<ExtensionSendRefusal, TransitionReason>> = {
  page_changed: 'ats_error',
  interactive_check: 'captcha_or_login_wall',
  passive_check_closed: 'captcha_or_login_wall',
  account_signed_in: 'captcha_or_login_wall',
  page_not_ready: 'unmapped_required_field',
};

export function toOneClick(tx: Tx, applicationId: string, reason: TransitionReason) {
  return applyTransition(tx, {
    applicationId,
    event: 'demote_lane',
    actor: 'worker:extension_send',
    reason,
    trace: currentOrigin(),
  });
}

function gateFor(
  opts: ExtensionSendOptions,
  tx: Tx,
  deployment: Deployment,
  decided: { readonly passiveChecks: boolean; readonly policyVersion: string },
): SubmitGate {
  return createSubmitGate({
    deployment,
    ...(opts.guardLogger === undefined ? {} : { logger: opts.guardLogger }),
    autoKilled: () => killed(opts, tx),
    passiveChecksOpen: () => Promise.resolve(decided.passiveChecks),
    // Reached only after `decideSend` said `send`, under its locks in this same transaction.
    approvalCheck: () => Promise.resolve({ covered: true }),
    laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: decided.policyVersion }),
  });
}

/** Runs in the caller's transaction, which holds the approval and application locks until it ends. */
export async function checkExtensionSend(
  opts: ExtensionSendOptions,
  tx: Tx,
  q: {
    readonly userId: string;
    readonly applicationId: string;
    readonly targetHost: string;
    readonly key: UserKey;
    readonly page: ExtensionPageFacts;
    readonly at: Date;
    readonly traceId: string;
  },
): Promise<SendCheck> {
  const { userId, applicationId, key, page, at } = q;
  const decided = await decideSend<ExtensionSendRefusal>(opts, tx, {
    userId,
    applicationId,
    key,
    at,
    before: (app, route) => {
      if (!route.allowed) return Promise.resolve('route_closed');
      if (pageOf(app.applyUrl).host !== q.targetHost.toLowerCase())
        return Promise.resolve('page_changed');
      return Promise.resolve(pageRefusal(page, app.applyUrl, route.passiveChecks));
    },
  });
  if (!decided.send) {
    const reason = TO_ONE_CLICK[decided.reason];
    if (reason !== undefined) await toOneClick(tx, applicationId, reason);
    return { send: false, reason: decided.reason };
  }
  const gate = gateFor(opts, tx, opts.deployment ?? currentDeployment(), decided);
  const verdict = await gate.check({
    applicationId,
    traceId: q.traceId,
    targetUrl: page.url,
    challengePresent: page.checkClass !== 'none',
    ...(page.checkClass === 'none' ? {} : { challengeClass: page.checkClass }),
  });
  return verdict.allowed
    ? { send: true, approvalId: decided.approvalId, app: decided.app }
    : { send: false, reason: 'target_refused' };
}
