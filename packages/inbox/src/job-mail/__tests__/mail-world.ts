/** People, sent applications and made-up mail for the sorter's tests (T-1014). */
import { randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import type { DataAccessHandle } from '@autopilot/db';
import { seedSentApplication, type TestDatabase } from '@autopilot/db/testing';
import { makeMailAddress } from '../addresses.js';

export interface MailWorld {
  readonly tdb: TestDatabase;
  readonly app: DataAccessHandle;
  readonly jobId: string;
  readonly key: Uint8Array;
  readonly domain: string;
}

type Status = 'PASS' | 'FAIL' | 'GRAY';
export interface Letter {
  from: string;
  subject?: string;
  text?: string;
  /** Default: the address it is delivered to. */
  to?: string;
  id?: string;
  dmarc?: Status;
  spam?: Status;
  virus?: Status;
  calendar?: string;
  truncated?: boolean;
  /** What SES writes above the message; null for a line that names nobody. */
  receivedFor?: string | null;
}

export const emailOf = (id: string) => `u-${id.slice(0, 8)}@example.test`;
export const jobsOf = (id: string) => emailOf(id).replace('@', '+jobs@');

/** A person with one address of ours and one application that was sent. */
export async function seedPerson(w: MailWorld, way: 'application' | 'forwarding') {
  const { tdb, app, jobId, key, domain } = w;
  const id = randomUUID();
  const application = await seedSentApplication(tdb.pool, { id, email: emailOf(id) }, jobId);
  const made = await app.withUserTx(id, (tx) =>
    makeMailAddress(
      tx,
      { user: new UserKey(id, 1, Buffer.alloc(32, 7)), address: key },
      {
        userId: id,
        way,
        domain,
        name: 'Jane Doe',
        accountEmail: emailOf(id),
        jobsAddresses: [jobsOf(id)],
      },
    ),
  );
  if (!made.made) throw new Error('no address');
  return { id, address: made.address, application };
}

/** What SES would store and announce for this letter. */
export function announceLetter(
  store: Map<string, Uint8Array>,
  domain: string,
  recipients: readonly string[],
  l: Letter,
) {
  const sesId = randomUUID();
  const way = recipients[0]?.endsWith(`@in.${domain}`) ? 'forwarding' : 'application';
  const objectKey = `${way}/${sesId}`;
  const forWhom = l.receivedFor === undefined ? recipients[0] : l.receivedFor;
  const received = `from mail.example (mail.example [192.0.2.1]) by inbound-smtp.us-east-1.amazonaws.com with SMTP id ${sesId}${
    forWhom == null ? '' : `\r\n for ${forWhom}`
  };\r\n Thu, 31 Dec 2026 12:00:00 +0000 (UTC)`;
  const headers = [
    { name: 'Received', value: received },
    { name: 'From', value: l.from },
    { name: 'To', value: l.to ?? recipients.join(', ') },
    { name: 'Subject', value: l.subject ?? 'Your application' },
    { name: 'Message-ID', value: l.id ?? `<${sesId}@mail.example>` },
  ];
  const body =
    l.calendar === undefined
      ? ['Content-Type: text/plain; charset=utf-8', '', l.text ?? '']
      : [
          'Content-Type: multipart/mixed; boundary=b',
          '',
          '--b',
          '',
          l.text ?? '',
          '--b',
          'Content-Type: text/calendar',
          '',
          l.calendar,
          '--b--',
        ];
  store.set(
    objectKey,
    Buffer.from([...headers.map((h) => `${h.name}: ${h.value}`), ...body].join('\r\n')),
  );
  const status = (s: Status | undefined, otherwise: Status) => ({ status: s ?? otherwise });
  return {
    notificationType: 'Received',
    receipt: {
      timestamp: new Date().toISOString(),
      recipients: [...recipients],
      spamVerdict: status(l.spam, 'PASS'),
      virusVerdict: status(l.virus, 'PASS'),
      spfVerdict: { status: 'FAIL' },
      dkimVerdict: { status: 'PASS' },
      dmarcVerdict: status(l.dmarc, 'PASS'),
      action: { type: 'S3', bucketName: 'b', objectKey },
    },
    mail: {
      messageId: sesId,
      source: 'bounce@ashbyhq.com',
      headersTruncated: l.truncated ?? false,
      headers,
    },
  };
}
