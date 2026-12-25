/**
 * Server-side calls for the outreach contacts page (T-604). The calls live in
 * `@autopilot/app-client/contacts`; web supplies its cookie transport through `call()`. The public
 * opt-out call carries no cookies at all, so it stays here.
 */
import * as api from '@autopilot/app-client/contacts';
import { ApiError, callRoute, optOut, type ContactView } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { ContactView };
export type { AddContactInput, AddResult } from '@autopilot/app-client/contacts';
export { ADD_NOTICE, FAILURE_TEXT, failureText } from '@autopilot/app-client/contacts';

export function loadContacts(deps: ApiDeps): Promise<Outcome<readonly ContactView[]>> {
  return api.loadContacts((fn) => call(deps, fn));
}

export function addContact(
  deps: ApiDeps,
  input: api.AddContactInput,
): Promise<Outcome<api.AddResult>> {
  return api.addContact((fn) => call(deps, fn), input);
}

export function markContactSuppressed(deps: ApiDeps, contactId: string): Promise<Outcome<true>> {
  return api.markContactSuppressed((fn) => call(deps, fn), contactId);
}

/** Public: a recipient asks never to be contacted. The API answers the same for any address. */
export async function sendOptOut(
  apiOrigin: string | undefined,
  email: string,
  fetchImpl?: typeof fetch,
  sign?: (method: string, path: string) => Record<string, string>,
): Promise<'ok' | 'invalid' | 'unavailable'> {
  if (apiOrigin === undefined) return 'unavailable';
  try {
    await callRoute(
      optOut,
      { body: { email } },
      {
        baseUrl: apiOrigin,
        getAuth: () => ({}),
        ...(sign ? { signRequest: sign } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      },
    );
    return 'ok';
  } catch (err) {
    return err instanceof ApiError && err.body.error.code === 'invalid_request'
      ? 'invalid'
      : 'unavailable';
  }
}
