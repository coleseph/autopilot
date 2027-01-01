/**
 * What may be stored at all (T-1013 section 3.1). The gate sees the envelope, SES's checks and the
 * headers, never the body, and runs before SES writes the message to the bucket. The sorter repeats
 * the same check, so the rules live here and not in the Lambda.
 */
import { GMAIL_CONFIRMATION_SENDER } from './confirmation.js';
import { canonicalMailbox, jobMailHash, type Way } from './address.js';

export interface GateMail {
  /** The envelope sender (SMTP MAIL FROM); empty for a bounce. */
  readonly envelopeFrom: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
  /** SES cuts headers off at 10 KB. */
  readonly headersTruncated: boolean;
  /** SES's SPF verdict is PASS. */
  readonly spfPass: boolean;
}

/** What the database knows of one address. It names no person and no mailbox. */
export interface AddressRecord {
  /** Null: the address is gone and only its hash is left. The gate says it is closed. */
  readonly way: Way | null;
  readonly state: 'active' | 'paused' | 'forward_only' | 'closed';
  /** Way 2: the hashes of the +jobs addresses a forwarded copy may be addressed to: one for each tag in use. */
  readonly jobsHashes: readonly string[];
  /** Way 2: the hash of the person's own mailbox, without a tag. */
  readonly mailboxHash: string | null;
  /** Way 2: a set-up of this address is open (T-1017), so Gmail's confirmation may come. */
  readonly setupOpen?: boolean;
}

type GateReason =
  | 'active'
  | 'forward_only'
  | 'unknown'
  | 'paused'
  | 'closed'
  | 'headers_unreadable'
  | 'not_addressed'
  | 'no_record_kept'
  | 'no_record_stopped';

export interface Verdict {
  readonly pass: boolean;
  readonly reason: GateReason;
  /**
   * Set when a forwarded copy is dropped because it was not addressed to the +jobs address.
   * `ownMailbox`: the envelope proves that the person's own mailbox sent it. Only those may ever
   * count toward a pause; a stranger can send junk to an address all day.
   */
  readonly drop?: { readonly ownMailbox: boolean };
}

/**
 * Mailbox providers whose envelope form on a forwarded copy we have recorded from real mailboxes
 * (docs/runbooks/inbound-mail.md, section 5). Only their drops count toward a pause (T-1013 section 7).
 * Empty until that is done: before it no address stops by itself.
 */
export const PROVEN_FORWARDERS: ReadonlySet<string> = new Set();

const stop = (reason: GateReason, drop?: Verdict['drop']): Verdict =>
  drop === undefined ? { pass: false, reason } : { pass: false, reason, drop };
const pass = (reason: GateReason): Verdict => ({ pass: true, reason });

const MAX_ADDRESSES = 200;

/** The header without its quoted names and (nested) comments, in one pass over hostile text. */
function withoutNamesAndComments(value: string): string {
  let out = '';
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charAt(i);
    if ((quoted || depth > 0) && c === '\\') i += 1;
    else if (quoted) quoted = c !== '"';
    else if (c === '(') depth += 1;
    else if (c === ')' && depth > 0) depth -= 1;
    else if (depth > 0) continue;
    else if (c === '"') quoted = true;
    else out += c;
  }
  return out;
}

/**
 * The addresses in a To or Cc header. Names and comments go first, or a stranger could put the
 * +jobs address in a display name and the message would count as addressed to it.
 */
export function addressesIn(value: string): string[] {
  const bare = withoutNamesAndComments(value);
  const angled = [...bare.matchAll(/<([^<>\s]*)>/gu)].map((m) => m[1] ?? '');
  const plain = bare
    .split(',')
    .filter((part) => !part.includes('<'))
    .flatMap((part) => part.split(/[\s;:]+/u));
  return [...angled, ...plain].filter((a) => a.includes('@')).slice(0, MAX_ADDRESSES);
}

export const valuesOf = (mail: GateMail, name: string): string[] =>
  mail.headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);

/** Cut off, or more than one From, To or Cc: a mail program and we could read different ones. */
const unreadable = (mail: GateMail): boolean =>
  mail.headersTruncated || ['from', 'to', 'cc'].some((n) => valuesOf(mail, n).length > 1);

/** Every address in To and Cc, or null when a mail program and we could read different ones. */
export const namedAddresses = (mail: GateMail): string[] | null =>
  unreadable(mail) ? null : [...valuesOf(mail, 'to'), ...valuesOf(mail, 'cc')].flatMap(addressesIn);

/** Exactly one From, and it is Gmail's confirmation sender. */
const fromGmailConfirmation = (mail: GateMail): boolean => {
  const from = valuesOf(mail, 'from');
  return (
    from.length === 1 &&
    addressesIn(from[0] ?? '').length === 1 &&
    addressesIn(from[0] ?? '')[0]?.toLowerCase() === GMAIL_CONFIRMATION_SENDER
  );
};

/** The verdict on one message for one address of ours. `record` is null for an unknown address. */
export function judge(
  mail: GateMail,
  way: Way,
  record: AddressRecord | null,
  key: Uint8Array,
): Verdict {
  if (record?.way === null) return stop('closed');
  // An address on the wrong host is as unknown as one we never gave.
  if (record?.way !== way) return stop('unknown');
  if (record.state === 'paused') return stop('paused');
  if (record.state === 'closed') return stop('closed');
  if (record.state === 'forward_only')
    return way === 'application' ? pass('forward_only') : stop('closed');
  if (way === 'application') return pass('active');

  const named = namedAddresses(mail);
  if (named === null) return stop('headers_unreadable');
  // Gmail's confirmation names the forwarding address itself, not +jobs: let it through while a set-up is
  // open, from Google's own sender with SPF passing. The sorter looks again and also wants DMARC.
  if (record.setupOpen === true && mail.spfPass && fromGmailConfirmation(mail))
    return pass('active');
  if (named.some((a) => record.jobsHashes.includes(jobMailHash(key, 'mailbox', a))))
    return pass('active');
  const ownMailbox =
    mail.spfPass &&
    record.mailboxHash !== null &&
    jobMailHash(key, 'mailbox', canonicalMailbox(mail.envelopeFrom)) === record.mailboxHash;
  return stop('not_addressed', { ownMailbox });
}

/**
 * The verdict when the database gave no answer. The two ways differ: in way 2 the person has the
 * original, and a slow database must not put a whole mailbox in our bucket; in way 1 ours is the
 * only copy, and a lost reply can cost an interview. The sorter looks again before it reads it.
 */
export const judgeWithoutRecord = (way: Way): Verdict =>
  way === 'application' ? pass('no_record_kept') : stop('no_record_stopped');
