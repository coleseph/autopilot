/** Server-side calls for employers' replies (T-1015); the calls live in `@autopilot/app-client/job-mail`. */
import * as api from '@autopilot/app-client/job-mail';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadJobMail(deps: SupportApiDeps): Promise<Outcome<readonly api.JobMailItem[]>> {
  return api.loadJobMail((fn) => call(deps, fn));
}

export function openJobMail(deps: SupportApiDeps, id: string): Promise<Outcome<api.JobMailText>> {
  return api.openJobMail((fn) => call(deps, fn), id);
}
