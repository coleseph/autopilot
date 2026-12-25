/**
 * Calls whose failures carry the API's field issues, so a form can show each message next to its
 * field (T-721, docs/plan/07_UX_SPEC.md). The outcome and wrapper live in `@autopilot/app-client`;
 * web supplies its cookie transport through `call()` (support-api.ts).
 */
import { callForm as callFormWith, type FormOutcome } from '@autopilot/app-client';
import { call, type SupportApiDeps } from './support-api.js';

export type { FormOutcome };

export function callForm<T>(
  deps: SupportApiDeps,
  run: Parameters<typeof callFormWith<T>>[1],
): Promise<FormOutcome<T>> {
  return callFormWith((fn) => call(deps, fn), run);
}
