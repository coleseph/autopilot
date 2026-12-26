/**
 * What the send approval screens read from a form or an address (T-955). Pure. A scope is only ever
 * built through `parseScope`, so the form, the step-up resume and the address all pass one check; the
 * API checks it again.
 */
import { parseScope, type ScopeFields } from '@autopilot/app-client/send-approval';
import type { SendScope } from '@autopilot/contracts';

export * from '@autopilot/app-client/send-approval';

/** Where a send approval action may return to; anything else goes to the settings page. */
export const SEND_RETURN_PATHS = ['/settings/sending', '/onboarding'] as const;
export type SendReturn = (typeof SEND_RETURN_PATHS)[number];

export function safeSendReturn(value: unknown): SendReturn {
  return typeof value === 'string' && (SEND_RETURN_PATHS as readonly string[]).includes(value)
    ? (value as SendReturn)
    : '/settings/sending';
}

const strings = (all: readonly unknown[]): string[] =>
  all.filter((v): v is string => typeof v === 'string');

const one = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The version, return path and scope from a send approval form. Undefined when anything is off. */
export function parseSendForm(
  form: FormData,
): { version: number; back: SendReturn; scope: SendScope } | undefined {
  const v = one(form.get('version'));
  if (!/^[1-9][0-9]{0,5}$/.test(v)) return undefined;
  const fields: ScopeFields = {
    profileIds: strings(form.getAll('profileId')),
    dailyLimit: one(form.get('dailyLimit')),
    minFit: one(form.get('minFit')),
    answerGroups: strings(form.getAll('answerGroup')),
    excludedCompanyIds: strings(form.getAll('excludedCompanyId')),
  };
  const scope = parseScope(fields);
  return scope === undefined
    ? undefined
    : { version: Number(v), back: safeSendReturn(form.get('returnTo')), scope };
}

/** The step-up page address for a scope: the page shows the code box and carries the scope as hidden fields. */
export function stepUpAddress(
  back: SendReturn,
  version: number,
  scope: SendScope,
  challenge?: string,
): string {
  const q = new URLSearchParams({ stepup: 'grant', v: String(version) });
  scope.profileIds.forEach((id) => q.append('p', id));
  q.set('limit', String(scope.dailyLimit));
  q.set('fit', String(scope.minFit));
  scope.answerGroups.forEach((g) => q.append('g', g));
  scope.excludedCompanyIds.forEach((id) => q.append('x', id));
  if (challenge !== undefined) q.set('challenge', challenge);
  return `${back}?${q.toString()}`;
}

type Query = Record<string, string | string[] | undefined>;
const many = (v: string | string[] | undefined): string[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];

/** The scope an address carries back to the step-up page; undefined when it is not a valid scope. */
export function scopeFromQuery(q: Query): { version: number; scope: SendScope } | undefined {
  const v = typeof q.v === 'string' && /^[1-9][0-9]{0,5}$/.test(q.v) ? Number(q.v) : 0;
  const scope = parseScope({
    profileIds: many(q.p),
    dailyLimit: typeof q.limit === 'string' ? q.limit : '',
    minFit: typeof q.fit === 'string' ? q.fit : '',
    answerGroups: many(q.g),
    excludedCompanyIds: many(q.x),
  });
  return v > 0 && scope !== undefined ? { version: v, scope } : undefined;
}
