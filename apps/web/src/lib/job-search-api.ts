/** T-962: server-side search calls for the All jobs tab; web supplies its cookie transport. */
import * as api from '@autopilot/app-client/jobs';
import type { JobSearchQuery } from '@autopilot/contracts';
import { call, type SupportApiDeps } from './support-api.js';

export function searchJobs(deps: SupportApiDeps, q: JobSearchQuery) {
  return api.searchJobs((fn) => call(deps, fn), q);
}

export function loadRole(deps: SupportApiDeps, roleId: string) {
  return api.loadRole((fn) => call(deps, fn), roleId);
}
