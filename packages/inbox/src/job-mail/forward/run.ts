/**
 * Sending once (T-1016 section 4). One call handles one claimed message. Everything that reaches
 * outside stands behind a port, so that a test can stop the worker after any step and look at what
 * arrived. Nothing here trusts what was true at the claim: the switch, the row and the mailbox are
 * read again just before the send.
 */
import { buildForward } from './message.js';

export interface Claimed {
  readonly userId: string;
  readonly messageId: string;
  readonly objectKey: string;
  readonly form: 'whole' | 'text';
}

/** What is read again as the person, after the claim. */
export interface Loaded {
  readonly state: string;
  readonly tries: number;
  readonly senderDomain: string;
  readonly senderVerified: boolean;
  readonly markedSpam: boolean;
  readonly wantsText: boolean;
  readonly mailbox: {
    readonly address: string;
    readonly verified: boolean;
    readonly paused: boolean;
  } | null;
}

export type SendFailure = 'refused' | 'throttled' | 'paused' | 'timeout';
export class SesError extends Error {
  constructor(
    readonly failure: SendFailure,
    readonly code?: string,
  ) {
    super(`ses ${failure}`);
  }
}

export interface ForwardPorts {
  switchOn(): Promise<boolean>;
  load(c: Claimed): Promise<Loaded | null>;
  /** Outside prod only the allow-list of T-717 may receive anything. */
  allowed(address: string): boolean;
  readObject(key: string): Promise<Uint8Array>;
  sendRaw(bytes: Uint8Array, to: string, tags: { forward: string; try: number }): Promise<void>;
  /** SES took it: `accepted_at` is stored. */
  recordAccepted(c: Claimed, at: Date): Promise<void>;
  /** Give the lease back; the row is due again at `at`. */
  defer(c: Claimed, at: Date, why: 'switch' | 'state' | 'mailbox' | 'throttled'): Promise<void>;
  /** A text version is asked for (section 5); the sorter makes it. */
  wantText(c: Claimed, at: Date): Promise<void>;
  /** A failed try counted by the caller. */
  failTry(c: Claimed, at: Date, result: 'refused_address' | 'soft_bounced'): Promise<void>;
}

export interface ForwardConfig {
  readonly from: string;
  readonly productName: string;
  readonly ourDomains: readonly string[];
  readonly tripKey: Uint8Array;
  readonly now: () => Date;
}

export type Outcome = 'sent' | 'deferred' | 'text_wanted' | 'failed' | 'gone';

const MINUTE = 60_000;
const later = (now: Date, minutes: number): Date => new Date(now.getTime() + minutes * MINUTE);

const onOurs = (address: string, ours: readonly string[]): boolean => {
  const host = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return ours.some((d) => host === d.toLowerCase() || host.endsWith(`.${d.toLowerCase()}`));
};

const mailboxOk = (
  box: NonNullable<Loaded['mailbox']>,
  p: ForwardPorts,
  cfg: ForwardConfig,
): boolean =>
  box.verified && !box.paused && !onOurs(box.address, cfg.ourDomains) && p.allowed(box.address);

export async function forwardOne(
  c: Claimed,
  p: ForwardPorts,
  cfg: ForwardConfig,
): Promise<Outcome> {
  const now = cfg.now();
  // 2. Ask again before sending.
  if (!(await p.switchOn())) {
    await p.defer(c, later(now, 1), 'switch');
    return 'deferred';
  }
  const row = await p.load(c);
  if (row === null || row.state !== 'waiting') return 'gone';
  const box = row.mailbox;
  if (box === null || !mailboxOk(box, p, cfg)) {
    await p.defer(c, later(now, 5), 'mailbox');
    return 'deferred';
  }
  const asText = c.form === 'text' || row.wantsText;
  if (asText) {
    // The text version is the sorter's work; here it is only asked for.
    await p.wantText(c, now);
    return 'text_wanted';
  }
  const raw = await p.readObject(c.objectKey);
  const built = buildForward({
    raw,
    senderDomain: row.senderDomain,
    senderVerified: row.senderVerified,
    markedSpam: row.markedSpam,
    to: box.address,
    from: cfg.from,
    productName: cfg.productName,
    ourDomains: cfg.ourDomains,
    messageId: c.messageId,
    tripKey: cfg.tripKey,
    now,
  });
  if (built.kind === 'text') {
    await p.wantText(c, now);
    return 'text_wanted';
  }
  // 3. Send. The recipient stands only in the call and the To header.
  try {
    await p.sendRaw(built.bytes, box.address, { forward: c.messageId, try: row.tries });
  } catch (err) {
    if (err instanceof SesError && err.failure === 'refused') {
      if (err.code === 'MessageRejected' || err.code === 'MessageTooLarge') {
        await p.wantText(c, now);
        return 'text_wanted';
      }
      await p.failTry(c, now, 'refused_address');
      return 'failed';
    }
    // Throttling, a paused account and our own timeout are not failed tries of the message.
    await p.defer(c, later(now, 1), 'throttled');
    return 'deferred';
  }
  // 4. SES answered: `accepted_at` is stored. Nothing is deleted yet.
  await p.recordAccepted(c, cfg.now());
  return 'sent';
}
