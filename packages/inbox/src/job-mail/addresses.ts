/**
 * Making an address for employers' replies (T-1014, docs/design/T-1013.md section 4). The page and
 * the routes that call this are T-1017.
 */
import { randomBytes } from 'node:crypto';
import { uuidv7, type UserKey } from '@autopilot/crypto';
import {
  addMailRuleTargets,
  claimMailAddress,
  encryptField,
  insertMailAddress,
  mailAddressRef,
  nextMailAddressAt,
  type Tx,
} from '@autopilot/db';
import { canonicalMailbox, forwardingHost, jobMailHash, type Way } from './address.js';
import { newLocalPart } from './make.js';

/** A taken ending is one in a million million. Five in a row means that something is broken. */
const TRIES = 5;

export interface NewMailAddress {
  readonly userId: string;
  readonly way: Way;
  /** The mail domain, not the host: a forwarding address goes on `in.` below it. */
  readonly domain: string;
  /** The name on the person's applications; empty when we have none. */
  readonly name: string;
  readonly accountEmail: string;
  /** Every +jobs address the person's profiles put on forms now. */
  readonly jobsAddresses: readonly string[];
}

export type MadeMailAddress =
  | { readonly made: true; readonly id: string; readonly address: string }
  | { readonly made: false; readonly nextAt: Date };

/** Makes the person's new address of one kind. The one before it is put aside in the same transaction. */
export async function makeMailAddress(
  tx: Tx,
  keys: {
    /** The person's own key; it seals the address. */
    readonly user: UserKey;
    /** The key behind the hashes, the same one the gate reads. */
    readonly address: Uint8Array;
    readonly random?: (size: number) => Uint8Array;
  },
  input: NewMailAddress,
): Promise<MadeMailAddress> {
  const { userId, way, domain } = input;
  const nextAt = await nextMailAddressAt(tx, userId, way);
  if (nextAt !== null) return { made: false, nextAt };

  const host = way === 'application' ? domain : forwardingHost(domain);
  for (let i = 0; i < TRIES; i += 1) {
    const address = `${newLocalPart(way, input.name, keys.random ?? randomBytes)}@${host}`;
    const addressHash = jobMailHash(keys.address, 'address', address);
    if (!(await claimMailAddress(tx, addressHash))) continue;
    const id = uuidv7();
    const forwarding = way === 'forwarding';
    await insertMailAddress(tx, {
      id,
      userId,
      way,
      domain,
      encAddress: encryptField(keys.user, mailAddressRef(userId, id), address),
      addressHash,
      mailboxHash: forwarding
        ? jobMailHash(keys.address, 'mailbox', canonicalMailbox(input.accountEmail))
        : null,
    });
    if (forwarding)
      await addMailRuleTargets(
        tx,
        userId,
        input.jobsAddresses.map((a) => jobMailHash(keys.address, 'mailbox', a)),
      );
    return { made: true, id, address };
  }
  throw new Error('no free mail address after five tries');
}
