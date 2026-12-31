import { renderFields, type Dialect } from './controls.js';
import { CLIENT_SCRIPT } from './client.js';
import { esc, page } from './html.js';
import type { Challenge, FieldDef, Section, Variant } from './model.js';

/** Everything that differs between vendors in the rendered application page. */
export interface Chrome {
  vendor: 'greenhouse' | 'lever' | 'ashby';
  dialect: Dialect;
  formId: string;
  jobHeading(variant: Variant): string;
  sectionWrap(section: Section, inner: string): string;
  /** Marker rendered on the form page when a captcha gates submission (pre-submit badge). */
  captchaBadge(): string;
  /** Page body shown after a submit that hit the captcha gate. */
  captchaChallenge(): string;
  /** An invisible check that asks nothing of a person: badge, hidden frames, hidden token. */
  passiveCheck(): string;
  /** A check widget shown from the start (a checkbox a person must press). */
  visibleCheck(): string;
  /** Page body shown after a submit that hit the email security-code step. */
  emailCodeStep(): string;
  loginWall(): string;
  confirmation(variant: Variant): string;
  closed(): string;
  submitLabel: string;
  /** The header of a page signed in to the vendor's own account, or the invitation to sign in. */
  accountBar?(signedIn: boolean): string;
}

const SECTION_ORDER: Section[] = ['standard', 'custom', 'eeoc', 'demographic', 'consent'];

function groupBySection(fields: FieldDef[]): Map<Section, FieldDef[]> {
  const groups = new Map<Section, FieldDef[]>();
  for (const s of SECTION_ORDER) {
    const inSection = fields.filter((f) => f.section === s);
    if (inSection.length) groups.set(s, inSection);
  }
  return groups;
}

function renderPageFields(
  chrome: Chrome,
  fields: FieldDef[],
  errors: Record<string, string>,
): string {
  return [...groupBySection(fields)]
    .map(([section, sectionFields]) =>
      chrome.sectionWrap(section, renderFields(chrome.dialect, sectionFields, errors)),
    )
    .join('\n');
}

export interface FormPageOptions {
  variant: Variant;
  action: string;
  challenge: Challenge;
  /** Errors keyed by canonical field key, from a rejected server-side validation. */
  errors?: Record<string, string>;
  /** `?account=signed_in` or `signed_out` shows the vendor's account header. */
  account?: 'signed_in' | 'signed_out' | undefined;
}

export function renderApplicationPage(chrome: Chrome, opts: FormPageOptions): string {
  const { variant, challenge } = opts;
  const errors = opts.errors ?? {};
  if (challenge === 'login') {
    return page({ title: variant.title, vendor: chrome.vendor, body: chrome.loginWall() });
  }
  const pageCount = Math.max(1, ...variant.fields.map((f) => f.page + 1));
  const steps = Array.from({ length: pageCount }, (_, i) => {
    const fields = variant.fields.filter((f) => f.page === i);
    const title = variant.pageTitles?.[i];
    const prev = i > 0 ? '<button type="button" data-step-prev>Back</button>' : '';
    const next =
      i < pageCount - 1
        ? '<button type="button" data-step-next>Next</button>'
        : `<button type="submit" id="submit_app" data-qa="btn-submit">${esc(chrome.submitLabel)}</button>`;
    return `<div data-step="${i}">${title ? `<h2>${esc(title)}</h2>` : ''}${renderPageFields(chrome, fields, errors)}<div>${prev}${next}</div></div>`;
  }).join('\n');
  const indicator = pageCount > 1 ? '<p data-step-indicator></p>' : '';
  const errorSummary = Object.keys(errors).length
    ? `<div role="alert" class="form-errors">Please fix ${Object.keys(errors).length} error(s) below.</div>`
    : '';
  const accountBar =
    opts.account === undefined ? '' : (chrome.accountBar?.(opts.account === 'signed_in') ?? '');
  const body = `${accountBar}${chrome.jobHeading(variant)}
${errorSummary}${indicator}
<form id="${esc(chrome.formId)}" data-fixture-form method="POST" action="${esc(opts.action)}" enctype="multipart/form-data" novalidate>
${steps}
${challengeMarkup(chrome, challenge)}
</form>
<script>${CLIENT_SCRIPT}</script>`;
  return page({ title: variant.title, vendor: chrome.vendor, body });
}

function challengeMarkup(chrome: Chrome, challenge: Challenge): string {
  if (challenge === 'captcha') return chrome.captchaBadge();
  if (challenge === 'captcha-passive') return chrome.passiveCheck();
  if (challenge === 'captcha-visible') return chrome.visibleCheck();
  return '';
}

export function renderBlocked(chrome: Chrome, variant: Variant, challenge: Challenge): string {
  const inner =
    challenge === 'email-code'
      ? chrome.emailCodeStep()
      : challenge === 'login'
        ? chrome.loginWall()
        : chrome.captchaChallenge();
  return page({ title: variant.title, vendor: chrome.vendor, body: inner });
}

export function renderConfirmation(chrome: Chrome, variant: Variant): string {
  return page({
    title: 'Application submitted',
    vendor: chrome.vendor,
    body: chrome.confirmation(variant),
  });
}

export function renderClosed(chrome: Chrome, variant: Variant): string {
  return page({ title: variant.title, vendor: chrome.vendor, body: chrome.closed() });
}
