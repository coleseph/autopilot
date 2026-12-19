/**
 * Lever adapter (T-406). Lever has no public form-schema API (the Postings API lists postings and
 * accepts submissions, but does not describe the form), so the schema always comes from the page
 * DOM. Planning, filling, verifying and submitting are shared from @autopilot/ats-core.
 */
import { createAdapter, type AtsAdapter } from '@autopilot/ats-core';
import { detectLever } from './detect.js';
import { isLeverConfirmation, leverNextStep, leverSubmitButton, parseLeverForm } from './dom.js';

export const leverSpec = {
  ats: 'lever' as const,
  detect: detectLever,
  /** No form API: the caller falls back to `parseForm` over a page snapshot. */
  fetchSchema: () => Promise.resolve(null),
  parseForm: parseLeverForm,
  nextStep: leverNextStep,
  submitButton: leverSubmitButton,
  isConfirmation: isLeverConfirmation,
};

export const lever: AtsAdapter = /* @__PURE__ */ createAdapter(leverSpec);

export { detectLever, LEVER_HOSTS } from './detect.js';
export { parseLeverForm } from './dom.js';
export { SYSTEM_FIELDS as LEVER_SYSTEM_FIELDS } from './names.js';
