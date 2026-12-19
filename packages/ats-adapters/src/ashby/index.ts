/**
 * Ashby adapter (T-407). Ashby has no public application-form API (its Job Postings API lists
 * jobs, not questions), so `fetchSchema` returns null and the schema always comes from the hosted
 * page (`parseForm`). Planning, filling, verifying and submitting are shared (@autopilot/ats-core).
 */
import { createAdapter, type AtsAdapter, type FormSchema } from '@autopilot/ats-core';
import { detectAshby } from './detect.js';
import { ashbyNextStep, ashbySubmitButton, isAshbyConfirmation, parseAshbyForm } from './dom.js';

/** No API schema: the caller parses the live page. Makes no request. */
export function fetchAshbySchema(): Promise<FormSchema | null> {
  return Promise.resolve(null);
}

export const ashbySpec = {
  ats: 'ashby' as const,
  detect: detectAshby,
  fetchSchema: fetchAshbySchema,
  parseForm: parseAshbyForm,
  nextStep: ashbyNextStep,
  submitButton: ashbySubmitButton,
  isConfirmation: isAshbyConfirmation,
};

export const ashby: AtsAdapter = /* @__PURE__ */ createAdapter(ashbySpec);

export { detectAshby, ASHBY_HOSTS } from './detect.js';
export { parseAshbyForm } from './dom.js';
export { ASHBY_SYSTEM_FIELDS, ashbySectionOf } from './names.js';
