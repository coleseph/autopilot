/**
 * Server-side calls for the send approval (T-955). The calls live in `@autopilot/app-client/send-approval`;
 * web supplies its cookie transport through `call()`, and the step-up cookie for a grant.
 */
import * as api from '@autopilot/app-client/send-approval';
import type { SendScope } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { SendApprovalView, SendApprovalWithdrawn } from '@autopilot/app-client/send-approval';

export function loadSendApproval(deps: SupportApiDeps): Promise<Outcome<api.SendApprovalView>> {
  return api.loadSendApproval((fn) => call(deps, fn));
}

export function grantSendApproval(
  deps: SupportApiDeps,
  version: number,
  scope: SendScope,
  stepUp = '',
): Promise<Outcome<api.SendApprovalView | 'stale'>> {
  return api.grantSendApproval((fn) => call(deps, fn, stepUp), {
    version,
    scope,
    client: 'web',
  });
}

export function narrowSendApproval(
  deps: SupportApiDeps,
  scope: SendScope,
): Promise<Outcome<api.SendApprovalView | 'stale'>> {
  return api.narrowSendApproval((fn) => call(deps, fn), scope, 'web');
}

export function withdrawSendApproval(
  deps: SupportApiDeps,
): Promise<Outcome<api.SendApprovalWithdrawn>> {
  return api.withdrawSendApproval((fn) => call(deps, fn), 'web');
}
