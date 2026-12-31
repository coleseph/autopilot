import type { Chrome } from '../../forms.js';
import { esc } from '../../html.js';
import { jobIdFor } from '../../ids.js';
import type { Section } from '../../model.js';
import { findVariantByJobId, html, json, type Site, type SiteDeps } from '../../site.js';
import { handleApiSubmit, handleHostedForm } from '../shared.js';
import { greenhouseJob } from './api.js';
import { greenhouseDialect } from './dialect.js';

export const GREENHOUSE_TOKEN = 'fixtureco';

const SECTION_HEADINGS: Partial<Record<Section, [string, string]>> = {
  eeoc: ['eeoc_fields', 'U.S. Equal Employment Opportunity Information'],
  demographic: ['demographic_questions', 'Voluntary demographic survey'],
  consent: ['data_compliance', 'Data privacy'],
};

const chrome: Chrome = {
  vendor: 'greenhouse',
  dialect: greenhouseDialect,
  formId: 'application-form',
  submitLabel: 'Submit application',
  jobHeading: (v) =>
    `<div id="app_body"><h1 class="section-header">${esc(v.title)}</h1><p>Fixture Co. - Remote (US)</p><h2>Apply for this job</h2></div>`,
  sectionWrap(section, inner) {
    const h = SECTION_HEADINGS[section];
    if (!h) return `<fieldset class="application--${section}">${inner}</fieldset>`;
    return `<fieldset id="${h[0]}" class="application--${section}"><legend>${esc(h[1])}</legend>${inner}</fieldset>`;
  },
  captchaBadge: () =>
    '<div class="grecaptcha-badge" data-style="bottomright" style="position:fixed;right:0;bottom:0;font-size:11px">protected by reCAPTCHA</div>' +
    '<div class="g-recaptcha" data-sitekey="fixture-sitekey" data-size="invisible"></div>' +
    '<textarea id="g-recaptcha-response" name="g-recaptcha-response" class="g-recaptcha-response" hidden></textarea>',
  captchaChallenge: () =>
    '<div class="grecaptcha-badge"></div><div style="position:absolute;top:0;left:0"><iframe title="recaptcha challenge expires in two minutes" src="about:blank" width="400" height="580"></iframe></div>' +
    '<p role="alert">Please complete the reCAPTCHA challenge to submit.</p>',
  passiveCheck: () =>
    '<div class="grecaptcha-badge" data-style="bottomright" style="position:fixed;right:0;bottom:0;width:256px;height:60px">' +
    '<div class="grecaptcha-logo"><iframe title="reCAPTCHA" src="about:blank" width="256" height="60"></iframe></div>' +
    '<div class="grecaptcha-error"></div>' +
    '<textarea id="g-recaptcha-response" name="g-recaptcha-response" class="g-recaptcha-response" style="display:none"></textarea></div>' +
    '<div style="visibility:hidden;position:absolute;top:-10000px"><iframe title="recaptcha challenge expires in two minutes" src="about:blank"></iframe></div>',
  visibleCheck: () =>
    '<div class="g-recaptcha" data-sitekey="fixture-sitekey"><div style="width:304px;height:78px">' +
    '<iframe title="reCAPTCHA" src="about:blank" width="304" height="78"></iframe></div>' +
    '<textarea id="g-recaptcha-response" name="g-recaptcha-response" class="g-recaptcha-response" style="display:none"></textarea></div>',
  emailCodeStep: () =>
    '<form id="email_verification" data-fixture-form-verify><h1>Verify your email address</h1><p>Enter the 8-character security code sent to your email address.</p>' +
    '<label for="security-code">Security code</label><input id="security-code" name="security_code" type="text" maxlength="8" autocomplete="one-time-code"><button type="button">Verify</button></form>',
  loginWall: () =>
    '<h1>Sign in to continue</h1><form id="login-form" action="#" method="post"><label for="login-email">Email</label><input id="login-email" type="email" name="email"><label for="login-password">Password</label><input id="login-password" type="password" name="password"><button type="submit">Sign in</button></form>',
  confirmation: () =>
    '<div id="application_confirmation" class="flash-pending"><h1>Thank you for applying.</h1><p>Your application has been submitted.</p></div>',
  accountBar: (signedIn) =>
    signedIn
      ? '<header><a href="#profile" aria-label="MyGreenhouse profile of Ada Lovelace">Ada L.</a><button type="button">Sign out</button></header>'
      : '<header><a href="#sign-in">Sign in to MyGreenhouse</a><button type="button">Autofill with MyGreenhouse</button></header>',
  closed: () => '<h1>The job you are looking for is no longer open.</h1>',
};

export function createGreenhouse(deps: SiteDeps): Site {
  const { variants } = deps;
  const json404 = json(404, { status: 404, error: 'Job not found' });
  return {
    vendor: 'greenhouse',
    variants,
    handle(req) {
      const segs = req.path.split('/').filter(Boolean);
      // Public Job Board API: /boards-api/v1/boards/{token}/jobs[/{id}]
      if (
        segs[0] === 'boards-api' &&
        segs[1] === 'v1' &&
        segs[2] === 'boards' &&
        segs[4] === 'jobs'
      ) {
        if (req.method === 'POST' && !segs[5]) return json(405, { error: 'Method not allowed' });
        const token = segs[3] ?? '';
        if (token !== GREENHOUSE_TOKEN) return json404;
        const origin = deps.origin();
        const jobId = segs[5];
        if (!jobId) {
          const jobs = variants
            .filter((v) => !v.closed)
            .map((v) => greenhouseJob(v, origin, token, false));
          return json(200, { jobs, meta: { total: jobs.length } });
        }
        const variant = findVariantByJobId('greenhouse', variants, jobId);
        if (!variant || variant.closed) return json404;
        if (req.method === 'POST') {
          const r = handleApiSubmit(deps, chrome, 'greenhouse', variant, req);
          if (r.outcome === 'rejected_validation')
            return json(422, { status: 422, error: 'Invalid attribute', errors: r.errors });
          if (r.outcome === 'blocked_challenge')
            return json(403, { status: 403, error: 'Challenge required' });
          return json(200, { success: 'Application submitted' });
        }
        return json(
          200,
          greenhouseJob(variant, origin, token, req.query.get('questions') === 'true'),
        );
      }
      // Hosted board: /{token}/jobs/{id}
      const hostedId = segs[2];
      if (segs.length === 3 && segs[0] === GREENHOUSE_TOKEN && segs[1] === 'jobs' && hostedId) {
        const variant = findVariantByJobId('greenhouse', variants, hostedId);
        if (!variant) return html(404, '<h1>Job not found</h1>');
        return handleHostedForm(
          deps,
          chrome,
          'greenhouse',
          variant,
          req,
          `/greenhouse/${GREENHOUSE_TOKEN}/jobs/${jobIdFor('greenhouse', variant.id)}`,
        );
      }
      return undefined;
    },
  };
}
