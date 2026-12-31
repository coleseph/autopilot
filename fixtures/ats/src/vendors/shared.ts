import {
  renderApplicationPage,
  renderBlocked,
  renderClosed,
  renderConfirmation,
  type Chrome,
} from '../forms.js';
import { html, resolveChallenge, type SiteRequest, type SiteResponse } from '../site.js';
import { processSubmission } from '../submit.js';
import type { SiteDeps } from '../site.js';
import type { Variant, Vendor } from '../model.js';
import { jobIdFor } from '../ids.js';

/** GET/POST of the hosted application page, identical flow for every vendor. */
export function handleHostedForm(
  deps: SiteDeps,
  chrome: Chrome,
  vendor: Vendor,
  variant: Variant,
  req: SiteRequest,
  actionPath: string,
): SiteResponse {
  const challenge = resolveChallenge(variant, req.query);
  if (challenge === undefined) return html(400, '<h1>Unknown challenge flag</h1>');
  if (variant.closed) return html(404, renderClosed(chrome, variant));
  const qs = req.query.toString();
  const action = qs ? `${actionPath}?${qs}` : actionPath;
  const flag = req.query.get('account');
  const account = flag === 'signed_in' || flag === 'signed_out' ? flag : undefined;
  if (req.method === 'GET')
    return html(200, renderApplicationPage(chrome, { variant, action, challenge, account }));

  const result = processSubmission({
    store: deps.store,
    vendor,
    dialect: chrome.dialect,
    variant,
    jobId: jobIdFor(vendor, variant.id),
    challenge,
    body: req.body ?? { fields: {}, files: {} },
  });
  if (result.outcome === 'rejected_validation') {
    return html(
      422,
      renderApplicationPage(chrome, { variant, action, challenge, errors: result.errors }),
    );
  }
  if (result.outcome === 'blocked_challenge')
    return html(200, renderBlocked(chrome, variant, challenge));
  return html(200, renderConfirmation(chrome, variant));
}

export interface ApiSubmitResult {
  outcome: 'accepted' | 'rejected_validation' | 'blocked_challenge';
  errors: Record<string, string>;
  submissionId: string;
}

/** Programmatic (API) submit endpoints go through the same recorder as hosted forms. */
export function handleApiSubmit(
  deps: SiteDeps,
  chrome: Chrome,
  vendor: Vendor,
  variant: Variant,
  req: SiteRequest,
): ApiSubmitResult {
  const challenge = resolveChallenge(variant, req.query) ?? variant.challenge;
  const r = processSubmission({
    store: deps.store,
    vendor,
    dialect: chrome.dialect,
    variant,
    jobId: jobIdFor(vendor, variant.id),
    challenge,
    body: req.body ?? { fields: {}, files: {} },
  });
  return { outcome: r.outcome, errors: r.errors, submissionId: r.submission.id };
}
