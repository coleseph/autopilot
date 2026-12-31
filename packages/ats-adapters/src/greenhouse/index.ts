/**
 * Greenhouse adapter (T-405): API-first schema (Job Board API, questions=true), DOM fallback,
 * shared planning and execution from @autopilot/ats-core.
 */
import { createAdapter, type AtsAdapter } from '@autopilot/ats-core';
import { fetchGreenhouseSchema } from './api.js';
import { detectGreenhouse } from './detect.js';
import {
  greenhouseNextStep,
  greenhouseSubmitButton,
  isGreenhouseConfirmation,
  isGreenhouseSignedIn,
  parseGreenhouseForm,
} from './dom.js';

export const greenhouseSpec = {
  ats: 'greenhouse' as const,
  detect: detectGreenhouse,
  fetchSchema: fetchGreenhouseSchema,
  parseForm: parseGreenhouseForm,
  nextStep: greenhouseNextStep,
  submitButton: greenhouseSubmitButton,
  isConfirmation: isGreenhouseConfirmation,
  signedIn: isGreenhouseSignedIn,
};

export const greenhouse: AtsAdapter = /* @__PURE__ */ createAdapter(greenhouseSpec);

export { detectGreenhouse, GREENHOUSE_HOSTS } from './detect.js';
export { fetchGreenhouseSchema, greenhouseApiToSchema, GreenhouseJobSchema } from './api.js';
export { parseGreenhouseForm } from './dom.js';
export { SYSTEM_FIELDS } from './names.js';
