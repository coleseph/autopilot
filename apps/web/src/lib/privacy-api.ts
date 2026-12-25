/**
 * Server-side calls for Settings > Data (T-723, T-210). The calls live in
 * `@autopilot/app-client/privacy`; web supplies its cookie transport through `call()`, and the
 * step-up cookie for a mutation. Every mutation needs a fresh step-up, which the API enforces.
 */
import * as api from '@autopilot/app-client/privacy';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { DataPageData, DeletionStatus, ExportStatus } from '@autopilot/app-client/privacy';

export function loadData(deps: SupportApiDeps): Promise<Outcome<api.DataPageData>> {
  return api.loadData((fn) => call(deps, fn));
}

export function requestExport(
  deps: SupportApiDeps,
  stepUp = '',
): Promise<Outcome<api.ExportStatus>> {
  return api.requestExport((fn) => call(deps, fn, stepUp));
}

/** A 10-minute link to a ready export. */
export function downloadExport(
  deps: SupportApiDeps,
  exportId: string,
  stepUp = '',
): Promise<Outcome<string>> {
  return api.downloadExport((fn) => call(deps, fn, stepUp), exportId);
}

export function requestDeletion(
  deps: SupportApiDeps,
  stepUp = '',
): Promise<Outcome<api.DeletionStatus>> {
  return api.requestDeletion((fn) => call(deps, fn, stepUp));
}

export function cancelDeletion(
  deps: SupportApiDeps,
  stepUp = '',
): Promise<Outcome<api.DeletionStatus>> {
  return api.cancelDeletion((fn) => call(deps, fn, stepUp));
}
