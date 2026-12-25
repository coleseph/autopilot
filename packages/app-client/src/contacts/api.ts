/**
 * Calls for the outreach contacts screen (T-604), moved from apps/web/src/lib/contacts-api.ts
 * (T-905). The API decides ownership. The public opt-out call carries no session, so it stays in web.
 */
import {
  callRoute,
  contactsAdd,
  contactsList,
  contactsMarkSuppressed,
  type ContactView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { ContactView };

export function loadContacts(call: Call): Promise<Outcome<readonly ContactView[]>> {
  return call(async (opts) => (await callRoute(contactsList, undefined, opts)).items);
}

export interface AddContactInput {
  readonly name: string;
  readonly email: string;
  readonly roleTitle?: string;
}

export type AddResult = 'added' | 'duplicate' | 'cap' | 'suppressed';

export function addContact(call: Call, input: AddContactInput): Promise<Outcome<AddResult>> {
  return call(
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

export function markContactSuppressed(call: Call, contactId: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(contactsMarkSuppressed, { body: { contactId } }, opts);
    return true as const;
  });
}
