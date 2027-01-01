/**
 * The forwarder's ports over the database, S3 and SES (T-1016 section 4). Every database step runs as
 * the person whose message it is. The mailbox hash keeps a changed address from inheriting another's
 * refusals; it is keyed with `mailboxKey` and a label of its own, so no other hash is ever the same.
 */
import { createHmac } from 'node:crypto';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import {
  anySwitchOn,
  askForText,
  deferForward,
  failForwardTry,
  loadForward,
  markAccepted,
  readForwardRow,
  type DataAccess,
} from '@autopilot/db';
import { retryAfterMinutes, type Claimed, type ForwardPorts, type Loaded } from '@autopilot/inbox';

export interface PortDeps {
  readonly data: Pick<DataAccess, 'withUserTx' | 'withGlobalReadTx'>;
  readonly s3: Pick<S3Client, 'send'>;
  readonly bucket: string;
  readonly send: (
    bytes: Uint8Array,
    to: string,
    tags: { forward: string; try: number },
  ) => Promise<void>;
  readonly mailboxKey: Uint8Array;
  /** Outside prod only: the allow-list of T-717. Null in prod, where everything is allowed. */
  readonly allowed: ((address: string) => boolean) | null;
}

export const mailboxHash = (key: Uint8Array, email: string): Buffer =>
  createHmac('sha256', key).update(`mailbox.v1:${email.trim().toLowerCase()}`).digest();

export function createForwardPorts(d: PortDeps): ForwardPorts {
  return {
    switchOn: async () => {
      // An unreadable switch counts as on, so nothing is sent when we cannot tell.
      try {
        return !(await d.data.withGlobalReadTx((tx) => anySwitchOn(tx, ['mail.forward.kill'])));
      } catch {
        return false;
      }
    },
    load: async (c: Claimed): Promise<Loaded | null> => {
      const s = await d.data.withUserTx(c.userId, (tx) =>
        loadForward(tx, c.userId, c.messageId, (email) => mailboxHash(d.mailboxKey, email)),
      );
      if (s === null) return null;
      return {
        state: s.state,
        tries: s.tries,
        senderDomain: s.senderDomain,
        senderVerified: s.senderVerified,
        markedSpam: s.markedSpam,
        wantsText: s.textWanted,
        textKey: s.textKey,
        mailbox: { address: s.email, verified: s.emailVerified, paused: s.paused },
      };
    },
    allowed: (address) => d.allowed === null || d.allowed(address),
    readObject: async (key) => {
      const out = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: key }));
      const body = out.Body;
      if (body === undefined) throw new Error('empty object');
      return body.transformToByteArray();
    },
    sendRaw: (bytes, to, tags) => d.send(bytes, to, tags),
    recordAccepted: (c, at) =>
      d.data.withUserTx(c.userId, (tx) => markAccepted(tx, c.messageId, at)),
    defer: (c, at) => d.data.withUserTx(c.userId, (tx) => deferForward(tx, c.messageId, at)),
    wantText: (c, at) => d.data.withUserTx(c.userId, (tx) => askForText(tx, c.messageId, at)),
    failTry: (c, at, result) =>
      d.data.withUserTx(c.userId, async (tx) => {
        const row = await readForwardRow(tx, c.messageId);
        await failForwardTry(tx, c.messageId, at, result, retryAfterMinutes(row?.tries ?? 1));
      }),
  };
}
