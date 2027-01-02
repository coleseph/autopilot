// Public surface of @autopilot/sending: what every send of an application shares, and the in-app send.
export { mailAddressRefused } from './metrics.js';
export { planInTx, planWithContext } from './plan.js';
export { applySendMove, placeSend } from './send-check.js';
export { snapshotSubmittedApplication } from './snapshot.js';
export { holdInAppSend, sendInApp, type InAppSendOutcome } from './in-app-send.js';
export type { InAppSendDeps } from './in-app-deliver.js';
export {
  sendInAppByPerson,
  type PersonSendOutcome,
  type PersonSendRefusal,
} from './in-app-person.js';
export { loadInAppReview, type InAppReview } from './in-app-review.js';
export { sharedWriter } from './shared-writer.js';
export type { SharedObjectWriter } from './in-app-prepare.js';
