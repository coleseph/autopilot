/**
 * Ashby adapter (T-407): DOM-first, because Ashby has no public form-schema API. Shared planning
 * and execution from @autopilot/ats-core; `fetchSchema` returns null, so the plan is built from
 * the form on the page the user opened (`parseForm`).
 */
import { createAdapter, type AtsAdapter } from '@autopilot/ats-core';
import { detectAshby } from './detect.js';
import { ashbyNextStep, ashbySubmitButton, isAshbyConfirmation, parseAshbyForm } from './dom.js';

export const ashbySpec = {
  ats: 'ashby' as const,
  detect: detectAshby,
  /** Ashby exposes no questions API (only the job list), so there is nothing to fetch. */
  fetchSchema: () => Promise.resolve(null),
  parseForm: parseAshbyForm,
  nextStep: ashbyNextStep,
  submitButton: ashbySubmitButton,
  isConfirmation: isAshbyConfirmation,
};

export const ashby: AtsAdapter = createAdapter(ashbySpec);

export { detectAshby } from './detect.js';
export { parseAshbyForm } from './dom.js';
export {
  SYSTEM_FIELDS as ASHBY_SYSTEM_FIELDS,
  sectionOfLabel as ashbySectionOfLabel,
} from './names.js';
