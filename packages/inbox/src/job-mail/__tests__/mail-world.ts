/** People, sent applications and made-up mail for the sorter's tests (T-1014). */
import { randomUUID } from 'node:crypto';
import { UserKey } from '@autopilot/crypto';
import type { DataAccessHandle } from '@autopilot/db';
import { insertTestSnapshot, type TestDatabase } from '@autopilot/db/testing';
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
}

export const emailOf = (id: string) => `u-${id.slice(0, 8)}@example.test`;
export const jobsOf = (id: string) => emailOf(id).replace('@', '+jobs@');

/** A person with one address of ours and one application that was sent. */
export async function seedPerson(w: MailWorld, way: 'application' | 'forwarding') {
  const { tdb, app, key, domain } = w;
  const id = randomUUID();
  await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
    id,
    `wos-${id}`,
    emailOf(id),
  ]);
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
  return { id, address: made.address, application: await seedSent(w, id) };
}

async function seedSent({ tdb, jobId }: MailWorld, userId: string): Promise<string> {
  const c = await tdb.pool.connect();
  try {
    await c.query('BEGIN');
    const { rows } = await c.query<{ id: string }>(
      "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'ashby', 'queued') RETURNING id",
      [userId, jobId],
    );
    const id = rows[0]?.id ?? '';
    await insertTestSnapshot(c, userId, id);
    // Test-only history: triggers off for this transaction (superuser).
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query("UPDATE applications SET state = 'submitted' WHERE id = $1", [id]);
    await c.query(
      `INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor, created_at)
       VALUES ($1, $2, 'queued', 'submitted', 'test_seed', 'system', now() - interval '2 days')`,
      [userId, id],
    );
    await c.query('COMMIT');
    return id;
  } finally {
    c.release();
  }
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
  const headers = [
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
