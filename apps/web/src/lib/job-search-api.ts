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

export function markRole(
  deps: SupportApiDeps,
  roleId: string,
  kind: api.RoleMarkKind,
  on: boolean,
) {
  return api.markRole((fn) => call(deps, fn), roleId, kind, on);
}

export function loadLoosenOptions(deps: SupportApiDeps, q: JobSearchQuery) {
  return api.loosenOptions((fn) => call(deps, fn), q);
}

/** The profile Apply adds to: the default active one, else the first; null when none or unreadable. */
export async function loadApplyProfileId(deps: SupportApiDeps): Promise<string | null> {
  const res = await api.loadProfiles((fn) => call(deps, fn));
  if (!res.ok) return null;
  const active = res.value.filter((p) => p.archivedAt === null);
  return (active.find((p) => p.isDefault) ?? active[0])?.id ?? null;
}

export function applyToRole(deps: SupportApiDeps, profileId: string, roleId: string) {
  return api.applyToRole((fn) => call(deps, fn), profileId, roleId);
}

export function loadSavedRoleIds(deps: SupportApiDeps) {
  return api.loadSavedRoleIds((fn) => call(deps, fn));
}

export function loadMarkedRoles(deps: SupportApiDeps, kind: api.RoleMarkKind) {
  return api.loadMarkedRoles((fn) => call(deps, fn), kind);
}
