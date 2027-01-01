/**
 * T-1016 section 8, real Postgres 16: the forwarder answers an ask for one bounce with SES's `SendBounce`, once,
 * in the words of the design, naming no person. A refusal for an old message ends the ask; throttling leaves it.
 */
import { randomBytes } from 'node:crypto';
import { SendBounceCommand } from '@aws-sdk/client-ses';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOUNCE_WORDS, sendBounces, type BounceDeps } from './bounce.js';

describe.skipIf(DATABASE_URL === undefined)('T-1016 the bounce for a closed address', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  const sent: SendBounceCommand[] = [];
  const warned: string[] = [];
  let fail: Error | null = null;
  const deps = (): BounceDeps => ({
    data,
    client: {
      send: (c) => {
        if (fail !== null) return Promise.reject(fail);
        sent.push(c);
        return Promise.resolve({});
      },
    },
    from: 'mailer-daemon@fwd.replies.example',
    reportingMta: 'fwd.replies.example',
    trace: testTraceOrigin,
    log: { warn: (m) => void warned.push(m) },
  });
  const ask = (ses: string) =>
    tdb.pool.query(
      'INSERT INTO mail_bounce_asks (ses_id, to_address, sender_hash) VALUES ($1, $2, $3)',
      [ses, 'gone@replies.example', randomBytes(32).toString('hex')],
    );
  const open = async () =>
    (await tdb.pool.query('SELECT count(*)::int AS n FROM mail_bounce_asks WHERE done_at IS NULL'))
      .rows[0]?.n as number;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'forward');
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('answers once from mailer-daemon with the words of the design, and names nobody', async () => {
    await ask('ses-1');
    expect(await sendBounces(deps())).toBe(1);
    const input = sent.at(-1)?.input;
    expect(input).toMatchObject({
      OriginalMessageId: 'ses-1',
      BounceSender: 'mailer-daemon@fwd.replies.example',
      Explanation: BOUNCE_WORDS,
      BouncedRecipientInfoList: [{ Recipient: 'gone@replies.example', BounceType: 'DoesNotExist' }],
    });
    expect(BOUNCE_WORDS).toBe(
      'This address is no longer in use. Please use another way to reach the applicant.',
    );
    expect(await open()).toBe(0);
    expect(await sendBounces(deps())).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('ends an ask that SES will never take, and keeps one it only throttled', async () => {
    await ask('ses-old');
    fail = Object.assign(new Error('planted@example.test is too old'), { name: 'MessageRejected' });
    await sendBounces(deps());
    expect(await open()).toBe(0);
    await ask('ses-busy');
    fail = Object.assign(new Error('slow down'), { name: 'Throttling' });
    await sendBounces(deps());
    expect(await open()).toBe(1);
    expect(warned).toEqual(['bounce not sent', 'bounce not sent']);
    fail = null;
  });
});
