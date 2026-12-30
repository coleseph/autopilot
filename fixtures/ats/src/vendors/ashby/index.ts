import type { Chrome } from '../../forms.js';
import { esc } from '../../html.js';
import { jobIdFor } from '../../ids.js';
import type { Section, Variant } from '../../model.js';
import { findVariantByJobId, html, json, type Site, type SiteDeps } from '../../site.js';
import { handleHostedForm } from '../shared.js';
import { ashbyDialect } from './dialect.js';

export const ASHBY_ORG = 'fixtureco';

const HEADINGS: Partial<Record<Section, string>> = {
  eeoc: 'U.S. Equal Employment Opportunity Information',
  demographic: 'Voluntary demographic survey',
  consent: 'Privacy',
};

const chrome: Chrome = {
  vendor: 'ashby',
  dialect: ashbyDialect,
  formId: 'ashby-application-form',
  submitLabel: 'Submit Application',
  jobHeading: (v) =>
    `<div class="ashby-job-posting-header"><h1>${esc(v.title)}</h1><nav><a href="#">Overview</a> <a href="#" aria-current="page">Application</a></nav></div>`,
  sectionWrap(section, inner) {
    const h = HEADINGS[section];
    return `<div class="_section_1k4yz_14 ashby-application-form-section-container" data-section="${section}">${h ? `<h2>${esc(h)}</h2>` : ''}${inner}</div>`;
  },
  captchaBadge: () =>
    '<div class="grecaptcha-badge" data-style="bottomright" style="position:fixed;right:0;bottom:0;font-size:11px">protected by reCAPTCHA</div>' +
    '<textarea name="g-recaptcha-response" class="g-recaptcha-response" hidden></textarea>',
  captchaChallenge: () =>
    '<div class="grecaptcha-badge"></div><iframe title="recaptcha challenge expires in two minutes" src="about:blank" width="400" height="580"></iframe><p role="alert">We could not verify that you are human. Please complete the challenge.</p>',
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
    '<div class="_verification_1x2ab_9"><h2>Verify your email</h2><p>Enter the verification code we emailed you to finish applying.</p>' +
    '<label for="security-code">Verification code</label><input id="security-code" name="security_code" type="text" maxlength="8" autocomplete="one-time-code"></div>',
  loginWall: () =>
    '<h1>Sign in</h1><form id="login-form" action="#" method="post"><label for="login-email">Email</label><input id="login-email" type="email" name="email"><label for="login-password">Password</label><input id="login-password" type="password" name="password"><button type="submit">Continue</button></form>',
  confirmation: () =>
    '<div class="ashby-application-form-success-container"><h2>Success</h2><p>Your application was successfully submitted. We\u2019ll be in touch soon!</p></div>',
  closed: () => '<h1>Job not found</h1><p>The job you requested was not found.</p>',
};

function job(v: Variant, origin: string, withComp: boolean) {
  const id = jobIdFor('ashby', v.id);
  const base = {
    id,
    title: v.title,
    department: 'Engineering',
    team: 'Platform',
    employmentType: 'FullTime',
    location: 'Remote - US',
    shouldDisplayCompensationOnJobPostings: withComp,
    publishedAt: '2026-01-02T14:00:00.000+00:00',
    isListed: true,
    isRemote: true,
    address: {
      postalAddress: {
        addressRegion: 'California',
        addressCountry: 'United States',
        addressLocality: 'San Francisco',
      },
    },
    jobUrl: `${origin}/ashby/${ASHBY_ORG}/${id}`,
    applyUrl: `${origin}/ashby/${ASHBY_ORG}/${id}/application`,
    descriptionHtml: `<p>${esc(v.description)}</p>`,
    descriptionPlain: v.description,
    secondaryLocations: [] as unknown[],
  };
  if (!withComp) return base;
  return {
    ...base,
    compensation: {
      compensationTierSummary: '$150K - $190K',
      scrapeableCompensationSalarySummary: '$150K - $190K',
      compensationTiers: [],
      summaryComponents: [
        {
          summary: '$150K - $190K',
          compensationType: 'Salary',
          interval: '1 YEAR',
          currencyCode: 'USD',
          minValue: 150000,
          maxValue: 190000,
        },
      ],
    },
  };
}

export function createAshby(deps: SiteDeps): Site {
  const { variants } = deps;
  return {
    vendor: 'ashby',
    variants,
    handle(req) {
      const segs = req.path.split('/').filter(Boolean);
      // Public Job Postings API: /api/posting-api/job-board/{org}
      if (segs[0] === 'api' && segs[1] === 'posting-api' && segs[2] === 'job-board') {
        if (req.method !== 'GET') return json(405, { error: 'Method not allowed' });
        if (segs[3] !== ASHBY_ORG) return json(404, { error: 'Job board not found' });
        const withComp = req.query.get('includeCompensation') === 'true';
        const jobs = variants.filter((v) => !v.closed).map((v) => job(v, deps.origin(), withComp));
        return json(200, { apiVersion: '1', jobs });
      }
      // Hosted pages: /{org}/{id} and /{org}/{id}/application
      const [org, id, tail] = segs;
      if (
        org === ASHBY_ORG &&
        id &&
        (segs.length === 2 || (segs.length === 3 && tail === 'application'))
      ) {
        const variant = findVariantByJobId('ashby', variants, id);
        if (!variant) return html(404, chrome.closed());
        if (segs.length === 2) {
          return html(
            200,
            `<!doctype html><html><body><h1>${esc(variant.title)}</h1><a href="/ashby/${ASHBY_ORG}/${id}/application">Apply for this Job</a></body></html>`,
          );
        }
        return handleHostedForm(
          deps,
          chrome,
          'ashby',
          variant,
          req,
          `/ashby/${ASHBY_ORG}/${id}/application`,
        );
      }
      return undefined;
    },
  };
}
