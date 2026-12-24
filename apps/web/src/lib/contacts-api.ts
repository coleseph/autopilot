/**
 * Server-side calls for the outreach contacts page (T-604). Like the needs-you queue, every call
 * goes through the API with the visitor's own cookies and CSRF token; the API decides ownership.
 * The public opt-out call carries no cookies at all.
 */
import {
  ApiError,
  callRoute,
  contactsAdd,
  contactsList,
  contactsMarkSuppressed,
  optOut,
  type ContactView,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { ContactView };

export function loadContacts(deps: ApiDeps): Promise<Outcome<readonly ContactView[]>> {
  return call(deps, async (opts) => (await callRoute(contactsList, undefined, opts)).items);
}

export interface AddContactInput {
  readonly name: string;
  readonly email: string;
  readonly roleTitle?: string;
}

export type AddResult = 'added' | 'duplicate' | 'cap' | 'suppressed';

export function addContact(deps: ApiDeps, input: AddContactInput): Promise<Outcome<AddResult>> {
  return call(
    deps,
    async (opts) =>
      (
        await callRoute(
          contactsAdd,
          {
            body: {
              name: input.name,
              email: input.email,
              ...(input.roleTitle === undefined || input.roleTitle === ''
                ? {}
                : { roleTitle: input.roleTitle }),
            },
          },
          opts,
        )
      ).result,
  );
}

export function markContactSuppressed(deps: ApiDeps, contactId: string): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(contactsMarkSuppressed, { body: { contactId } }, opts);
    return true as const;
  });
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

export const ADD_NOTICE: Readonly<Record<string, string>> = {
  added: 'Contact added.',
  duplicate: 'You already have this contact.',
  cap: 'You have added the most contacts allowed this week. Try again next week.',
  suppressed: 'This person has asked not to be contacted, so the contact was not added.',
  marked: 'Marked. Nobody will be able to contact this address through Autopilot.',
};

export const FAILURE_TEXT: Readonly<Record<string, string>> = {
  invalid: 'Check the name and email address and try again.',
  signed_out: 'Your session ended. Sign in again.',
  not_found: 'That contact was not found.',
  unavailable: 'Contacts are unavailable right now. Nothing was changed.',
};

export const failureText = (reason: string): string =>
  Object.hasOwn(FAILURE_TEXT, reason)
    ? (FAILURE_TEXT[reason] ?? 'Contacts are unavailable right now. Nothing was changed.')
    : 'Contacts are unavailable right now. Nothing was changed.';
