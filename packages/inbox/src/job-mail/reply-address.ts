/**
 * The person's choice of address for employers' replies (T-1017, docs/design/T-1013.md section 4.2).
 * `application` is an address of ours (nothing to set up); `forwarding` is the person's own rule, which
 * needs an address of ours to send to; null is their plain address. Choosing never touches an application
 * that is already prepared: an application stores the address it was given (T-1017 AC 6).
 * Never returns a second address of a kind while one is current: choosing twice changes nothing.
 */
import type { UserKey } from '@autopilot/crypto';
import {
  addMailRuleTargets,
  decryptField,
  jobsAddressesOf,
  listMailAddresses,
  mailAddressRef,
  setReplyAddressChoice,
  type Tx,
} from '@autopilot/db';
/** What the person chose; null is their plain address (the same type as core's `ReplyAddressChoice`). */
export type ReplyAddressChoice = 'application' | 'forwarding' | null;

import { makeMailAddress } from './addresses.js';
import { jobMailHash } from './address.js';

export interface ReplyAddressKeys {
  readonly user: UserKey;
  readonly address: Uint8Array;
}

export interface ReplyAddressState {
  readonly choice: ReplyAddressChoice;
  /** Our address for the person's applications, when they have one that is current. */
  readonly applicationAddress: string | null;
  /** Our address their own rule sends to, when they have one that is current. */
  readonly forwardingAddress: string | null;
}

/** What the person has now. Addresses are opened only here, for the person's own page. */
export async function readReplyAddresses(
  tx: Tx,
  key: UserKey,
  userId: string,
  choice: ReplyAddressChoice,
): Promise<ReplyAddressState> {
  const rows = await listMailAddresses(tx, userId);
  const open = (way: 'application' | 'forwarding'): string | null => {
    const r = rows.find((x) => x.way === way && x.state === 'active' && !x.replaced);
    return r === undefined
      ? null
      : decryptField<string>(key, mailAddressRef(userId, r.id), r.encAddress);
  };
  return { choice, applicationAddress: open('application'), forwardingAddress: open('forwarding') };
}

export type ChooseResult =
  | { readonly kind: 'chosen'; readonly state: ReplyAddressState }
  /** One address of a kind is made at most once in a while; when to try again. */
  | { readonly kind: 'wait'; readonly nextAt: Date };

export async function chooseReplyAddress(
  tx: Tx,
  keys: ReplyAddressKeys,
  input: {
    readonly userId: string;
    readonly choice: ReplyAddressChoice;
    readonly domain: string;
  },
): Promise<ChooseResult> {
  const { userId, choice } = input;
  const who = await jobsAddressesOf(tx, userId);
  if (who === null) throw new Error('no such user');
  let state = await readReplyAddresses(tx, keys.user, userId, choice);
  if (
    choice !== null &&
    (choice === 'application' ? state.applicationAddress : state.forwardingAddress) === null
  ) {
    const made = await makeMailAddress(tx, keys, {
      userId,
      way: choice,
      domain: input.domain,
      // The name on their applications, so that the address starts with it (design 4.1).
      name: who.legalName,
      accountEmail: who.accountEmail,
      jobsAddresses: who.jobsAddresses,
    });
    if (!made.made) return { kind: 'wait', nextAt: made.nextAt };
  }
  // A profile that got a new tag since must be covered by the rule's targets too (T-1017).
  if (choice === 'forwarding')
    await addMailRuleTargets(
      tx,
      userId,
      who.jobsAddresses.map((a) => jobMailHash(keys.address, 'mailbox', a)),
    );
  await setReplyAddressChoice(tx, userId, choice);
  state = await readReplyAddresses(tx, keys.user, userId, choice);
  return { kind: 'chosen', state };
}
