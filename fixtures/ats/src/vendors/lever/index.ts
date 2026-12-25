import type { Chrome } from '../../forms.js';
import { esc } from '../../html.js';
import { jobIdFor } from '../../ids.js';
import type { Section, Variant } from '../../model.js';
import { findVariantByJobId, html, json, type Site, type SiteDeps } from '../../site.js';
import { handleApiSubmit, handleHostedForm } from '../shared.js';
import { leverDialect } from './dialect.js';

export const LEVER_SITE = 'fixtureco';

const HEADINGS: Partial<Record<Section, string>> = {
  eeoc: 'U.S. Equal Employment Opportunity Information',
  demographic: 'Voluntary demographic survey',
  consent: 'Consent',
};

const chrome: Chrome = {
  vendor: 'lever',
  dialect: leverDialect,
  formId: 'application-form',
  submitLabel: 'Submit application',
  jobHeading: (v) =>
    `<div class="posting-headline"><h2>${esc(v.title)}</h2><div class="posting-categories">Remote / Engineering / Full-time</div></div>`,
  sectionWrap(section, inner) {
    const h = HEADINGS[section];
    const cls =
      section === 'eeoc' || section === 'demographic' ? 'eeo-section' : 'application-section';
    return `<div class="section ${cls}">${h ? `<h4>${esc(h)}</h4>` : ''}${inner}</div>`;
  },
  captchaBadge: () =>
    '<div id="h-captcha" class="h-captcha" data-sitekey="fixture-sitekey"><iframe title="Widget containing checkbox for hCaptcha security challenge" data-hcaptcha-widget-id="fixture" src="about:blank" width="303" height="78"></iframe>' +
    '<textarea name="h-captcha-response" hidden></textarea></div>',
  captchaChallenge: () =>
    '<div class="h-captcha"><iframe title="Main content of the hCaptcha challenge" data-hcaptcha-widget-id="fixture" src="about:blank" width="400" height="600"></iframe></div><p role="alert">Please verify you are human.</p>',
  passiveCheck: () =>
    '<div class="h-captcha" data-sitekey="fixture-sitekey" data-size="invisible">' +
    '<iframe title="Widget containing checkbox for hCaptcha security challenge" data-hcaptcha-widget-id="fixture" src="about:blank" style="display:none"></iframe>' +
    '<textarea name="h-captcha-response" hidden></textarea><textarea name="g-recaptcha-response" hidden></textarea></div>' +
    '<div style="visibility:hidden;position:absolute;top:-10000px"><iframe title="Main content of the hCaptcha challenge" src="about:blank"></iframe></div>',
  visibleCheck: () =>
    '<div class="h-captcha" data-sitekey="fixture-sitekey"><iframe title="Widget containing checkbox for hCaptcha security challenge" data-hcaptcha-widget-id="fixture" src="about:blank" width="303" height="78"></iframe>' +
    '<textarea name="h-captcha-response" hidden></textarea></div>',
  emailCodeStep: () =>
    '<div class="application-verification"><h2>Check your email</h2><p>We sent a verification code to your email address. Enter the code to submit your application.</p>' +
    '<label for="security-code">Verification code</label><input id="security-code" name="security_code" type="text" maxlength="8" autocomplete="one-time-code"></div>',
  loginWall: () =>
    '<h2>Log in to apply</h2><form id="login-form" action="#" method="post"><label for="login-email">Email</label><input id="login-email" type="email" name="email"><label for="login-password">Password</label><input id="login-password" type="password" name="password"><button type="submit">Log in</button></form>',
  confirmation: () =>
    '<div class="application-confirmation"><h2>Application submitted!</h2><p>Thanks for applying. We have received your application.</p></div>',
  closed: () =>
    '<div class="error-page"><h1>404</h1><p>Sorry, we couldn\u2019t find anything here</p></div>',
};

function posting(v: Variant, origin: string) {
  const id = jobIdFor('lever', v.id);
  const plain = `${v.description}\n`;
  return {
    additional: '<div>Fixture Co is a fictional employer.</div>',
    additionalPlain: 'Fixture Co is a fictional employer.',
    applyUrl: `${origin}/lever/${LEVER_SITE}/${id}/apply`,
    categories: {
      commitment: 'Full-time',
      department: 'Engineering',
      location: 'Remote - US',
      team: 'Platform',
      allLocations: ['Remote - US'],
    },
    country: 'US',
    createdAt: 1767355200000,
    description: `<div>${esc(v.description)}</div>`,
    descriptionPlain: plain,
    descriptionBody: `<div>${esc(v.description)}</div>`,
    descriptionBodyPlain: plain,
    hostedUrl: `${origin}/lever/${LEVER_SITE}/${id}`,
    id,
    lists: [{ text: 'What you will do', content: '<li>Build things</li>' }],
    opening: `<div>${esc(v.title)}</div>`,
    openingPlain: v.title,
    text: v.title,
    workplaceType: 'remote',
  };
}

export function createLever(deps: SiteDeps): Site {
  const { variants } = deps;
  return {
    vendor: 'lever',
    variants,
    handle(req) {
      const segs = req.path.split('/').filter(Boolean);
      // Public Postings API: /api/v0/postings/{site}[/{id}]
      if (segs[0] === 'api' && segs[1] === 'v0' && segs[2] === 'postings') {
        if (segs[3] !== LEVER_SITE) return json(404, { ok: false, error: 'Document not found' });
        const origin = deps.origin();
        const jobId = segs[4];
        if (!jobId)
          return json(
            200,
            variants.filter((v) => !v.closed).map((v) => posting(v, origin)),
          );
        const variant = findVariantByJobId('lever', variants, jobId);
        if (!variant || variant.closed)
          return json(404, { ok: false, error: 'Document not found' });
        if (req.method === 'POST') {
          const r = handleApiSubmit(deps, chrome, 'lever', variant, req);
          if (r.outcome === 'rejected_validation')
            return json(400, { ok: false, error: 'Validation failed', errors: r.errors });
          if (r.outcome === 'blocked_challenge')
            return json(403, { ok: false, error: 'Challenge required' });
          return json(200, { ok: true, applicationId: r.submissionId });
        }
        return json(200, posting(variant, origin));
      }
      // Hosted pages: /{site}/{id} and /{site}/{id}/apply
      const [site, id, tail] = segs;
      if (
        site === LEVER_SITE &&
        id &&
        (segs.length === 2 || (segs.length === 3 && tail === 'apply'))
      ) {
        const variant = findVariantByJobId('lever', variants, id);
        if (!variant) return html(404, chrome.closed());
        if (segs.length === 2) {
          return html(
            200,
            `<!doctype html><html><body><h2>${esc(variant.title)}</h2><a class="postings-btn template-btn-submit" href="/lever/${LEVER_SITE}/${id}/apply">Apply for this job</a></body></html>`,
          );
        }
        return handleHostedForm(
          deps,
          chrome,
          'lever',
          variant,
          req,
          `/lever/${LEVER_SITE}/${id}/apply`,
        );
      }
      return undefined;
    },
  };
}
