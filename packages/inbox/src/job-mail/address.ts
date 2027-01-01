/**
 * The addresses of T-1013 section 4. Two kinds on two hosts, so that SES can keep them apart before
 * any code of ours has run: application addresses (way 1, the employer writes to us) on the mail
 * domain itself, forwarding addresses (way 2, the person's own rule sends a copy) on `in.` below it.
 */
import { createHmac } from 'node:crypto';

export type Way = 'application' | 'forwarding';

/** Where forwarding addresses live. SES matches a receipt rule by host, so this decides the prefix. */
export const forwardingHost = (domain: string): string => `in.${domain}`;

const lower = (address: string): string => address.trim().toLowerCase();

/** Which way an address belongs to, or null when its host is not one of ours. */
export function wayOfAddress(address: string, domain: string): Way | null {
  const host = lower(address).split('@').at(-1);
  if (host === domain) return 'application';
  if (host === forwardingHost(domain)) return 'forwarding';
  return null;
}

/**
 * The keyed hash an address is looked up by. Closed addresses exist only as these hashes, so the
 * key and this function can never change (T-1013 section 5). The purpose is part of the input: the
 * hash of a person's mailbox is never the hash of an address of ours.
 */
export function jobMailHash(
  key: Uint8Array,
  purpose: 'address' | 'mailbox' | 'bounce_sender',
  address: string,
): string {
  if (key.byteLength < 32) throw new Error('the job mail address key needs at least 32 bytes');
  return createHmac('sha256', key)
    .update(`job-mail:v1:${purpose}:${lower(address)}`)
    .digest('hex');
}

/**
 * A mailbox without its `+tag`, as an envelope sender names it. Gmail writes the mailbox's own
 * address there when it forwards, as `name+caf_=<target>@gmail.com`. That form is from experience
 * and not from documentation: nothing may stop an address by itself until it is recorded from real
 * mailboxes (docs/runbooks/inbound-mail.md).
 */
export function canonicalMailbox(address: string): string {
  const clean = lower(address);
  const at = clean.lastIndexOf('@');
  if (at <= 0) return clean;
  const local = clean.slice(0, at).split('+')[0] ?? '';
  return `${local}${clean.slice(at)}`;
}
