/**
 * Production review source (T-412, T-708): reads the review data and sends the user's decisions to
 * the API with the visitor's own cookies. The calls and their error mapping live in
 * `@autopilot/app-client/review` so the phone sends the same decisions (T-905). Each decision
 * carries one client key, so a retry of the same click is the same decision. Refusals the user can
 * act on come back as values (ReviewOutcome); any other failure is `unavailable`.
 */
import type { Call, Outcome } from '@autopilot/app-client';
import * as api from '@autopilot/app-client/review';
import { call, type SupportApiDeps } from '../lib/support-api.js';
import { serverDeps } from '../lib/server-api.js';
import { ReviewUnavailableError, type ReviewOutcome, type ReviewSource } from './source-types.js';

export { outcomeOf, resumeOutcomeOf } from '@autopilot/app-client/review';

async function deps(): Promise<SupportApiDeps> {
  return await serverDeps();
}

const UNAVAILABLE: ReviewOutcome = { ok: false, kind: 'unavailable' };

/** One decision: the route's refusals are values, and any other failure is "unavailable". */
async function decide(run: (c: Call) => Promise<Outcome<ReviewOutcome>>) {
  const d = await deps();
  const res = await run((fn) => call(d, fn));
  return res.ok ? res.value : UNAVAILABLE;
}

export function createApiReviewSource(): ReviewSource {
  return {
    async load(applicationId) {
      const d = await deps();
      const res = await api.loadReview((fn) => call(d, fn), applicationId);
      if (res.ok) return res.value;
      if (res.reason === 'not_found') return null;
      throw new ReviewUnavailableError();
    },
    saveEdit: (applicationId, data, clientKey) =>
      decide((c) => api.saveReviewEdit(c, applicationId, data, clientKey)),
    approveCoverTemplate: (applicationId) =>
      decide((c) => api.approveCoverTemplate(c, applicationId)),
    approve: (applicationId, draftVersion, clientKey, withCoverTemplate, confirmEmployer) =>
      decide((c) =>
        api.approveReview(
          c,
          applicationId,
          draftVersion,
          clientKey,
          withCoverTemplate === true,
          confirmEmployer === true,
        ),
      ),
    async sendOffer(applicationId) {
      const d = await deps();
      const res = await api.loadSendOffer((fn) => call(d, fn), applicationId);
      return res.ok ? res.value : null;
    },
    async send(applicationId, view, agreedKeys, clientKey, withCoverTemplate) {
      const d = await deps();
      const res = await api.pressSend(
        (fn) => call(d, fn),
        applicationId,
        view,
        agreedKeys,
        clientKey,
        withCoverTemplate === true,
      );
      // A press that got no usable answer may still have been stored: never "nothing was sent".
      return res.ok ? res.value : { ok: false, kind: 'unconfirmed' };
    },
    async sendInApp(press) {
      const d = await deps();
      const res = await api.sendReview((fn) => call(d, fn), press);
      return res.ok ? res.value : null;
    },
    skip: (applicationId, reason, clientKey) =>
      decide((c) => api.skipReview(c, applicationId, reason, clientKey)),
    async resumeFile(applicationId, format) {
      const d = await deps();
      const res = await api.loadResumeFile((fn) => call(d, fn), applicationId, format);
      return res.ok ? res.value : { ok: false, kind: 'unavailable' };
    },
  };
}
