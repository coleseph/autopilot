/**
 * T-1014 part 3, the whole service against real Postgres: messages come out of a queue, each is read
 * in a child of its own and sorted under the service's login, at the rate of the design's burst. All
 * mail is made up; S3 and SQS are stand-ins in this process.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  type GetObjectCommand,
} from '@aws-sdk/client-s3';
import { DeleteMessageCommand } from '@aws-sdk/client-sqs';
import type { DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { announceLetter, jobsOf, seedPerson, type Letter } from '@autopilot/inbox/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mainMail, type RunningMailService } from './mail-main.js';
import { buildSandbox } from './resume/sandbox/build.js';

const KEY = 'k'.repeat(43);
const DOMAIN = 'replies.example.test';
const REJECTED =
  'Thank you for your interest. We have decided to pursue other candidates for this role.';
/** T-1013 section 3.3: 20 a second. A minute of it takes a minute, so CI runs a few seconds. */
const PER_SECOND = 20;
const SECONDS = Number(process.env['T1014_LOAD_SECONDS'] ?? '5');

interface Waiting {
  readonly Body: string;
  readonly ReceiptHandle: string;
  readonly at: number;
}

/** One queue and one bucket in memory, with the time each message took. */
function cloud() {
  const objects = new Map<string, Uint8Array>();
  const queue: Waiting[] = [];
  const inHand = new Map<string, Waiting>();
  const took: number[] = [];
  let wake: () => void = () => undefined;
  let n = 0;
  const s3 = (cmd: unknown) => {
    if (cmd instanceof DeleteObjectCommand) {
      objects.delete(cmd.input.Key ?? '');
      return Promise.resolve({});
    }
    if (cmd instanceof ListObjectsV2Command)
      return Promise.resolve({
        Contents: [...objects.keys()]
          .filter((k) => k.startsWith(cmd.input.Prefix ?? ''))
          .map((Key) => ({ Key, LastModified: new Date(), Size: 1 })),
      });
    const bytes = objects.get((cmd as GetObjectCommand).input.Key ?? '');
    if (bytes === undefined)
      return Promise.reject(Object.assign(new Error('gone'), { name: 'NoSuchKey' }));
    return Promise.resolve({ Body: { transformToByteArray: () => Promise.resolve(bytes) } });
  };
  const sqs = async (cmd: unknown, opts?: { abortSignal?: AbortSignal }) => {
    if (cmd instanceof DeleteMessageCommand) {
      const m = inHand.get(cmd.input.ReceiptHandle ?? '');
      if (m !== undefined) took.push(Date.now() - m.at);
      return {};
    }
    if (queue.length === 0)
      await new Promise<void>((resolve) => {
        wake = resolve;
        opts?.abortSignal?.addEventListener('abort', () => {
          resolve();
        });
      });
    const most = (cmd as { input: { MaxNumberOfMessages?: number } }).input.MaxNumberOfMessages;
    const Messages = queue.splice(0, most ?? 1);
    for (const m of Messages) inHand.set(m.ReceiptHandle, m);
    return { Messages };
  };
  return {
    objects,
    took,
    clients: { s3: { send: s3 } as never, sqs: { send: sqs } as never },
    put(announcement: unknown) {
      queue.push({
        Body: JSON.stringify(announcement),
        ReceiptHandle: `h${String(n++)}`,
        at: Date.now(),
      });
      wake();
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('the mail service (T-1014 part 3)', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let dir = '';
  let service: RunningMailService | null = null;
  let jobId = '';
  let written = '';
  const c = cloud();

  const person = () =>
    seedPerson({ tdb, app, jobId, key: Buffer.from(KEY), domain: DOMAIN }, 'forwarding');
  const post = (p: { id: string; address: string }, l: Partial<Letter> = {}) => {
    c.put(
      announceLetter(c.objects, DOMAIN, [p.address], {
        to: jobsOf(p.id),
        from: '"Initech Example Hiring Team" <no-reply@ashbyhq.com>',
        text: REJECTED,
        ...l,
      }),
    );
  };

  beforeAll(async () => {
    for (const out of [process.stdout, process.stderr])
      vi.spyOn(out, 'write').mockImplementation((s) => {
        written += String(s);
        return true;
      });
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    const co = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name, normalized_name, domain) VALUES ('Initech Example', 'initech example', 'initech.example') RETURNING id",
    );
    const j = await tdb.pool.query<{ id: string }>(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, 'h-t1014-main') RETURNING id",
      [co.rows[0]?.id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    jobId = j.rows[0]?.id ?? '';
    dir = mkdtempSync(join(tmpdir(), 'mail-main-'));
    service = await mainMail(
      {
        ENV: 'test',
        DATABASE_URL: await tdb.loginUrl('mail'),
        HEALTH_PORT: '0',
        JOB_MAIL_DOMAIN: DOMAIN,
        JOB_MAIL_BUCKET: 'job-mail',
        JOB_MAIL_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/1/q',
        JOB_MAIL_ADDRESS_KEY: KEY,
        JOB_MAIL_MESSAGE_KEY: 'm'.repeat(43),
      },
      {
        ...c.clients,
        parserScript: await buildSandbox(dir, join(import.meta.dirname, 'inbound/parse-child.ts')),
      },
    );
  }, 120_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await service?.stop();
    await app.close();
    await tdb.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is ready when the database answers', async () => {
    const res = await fetch(`http://127.0.0.1:${String(service?.healthPort)}/readyz`);
    expect(res.status).toBe(200);
    // The hourly clean-up starts with the service.
    await vi.waitFor(() => {
      expect(written).toContain('job mail tidied');
    });
  });

  it('T-1014 AC 3: a reply is sorted, its object goes, and nothing it says is written anywhere', async () => {
    const p = await person();
    const PLANTED = 'quokka-7731';
    post(p, {
      subject: `Your application ${PLANTED}`,
      text: `${REJECTED} ${PLANTED}`,
      id: `<${PLANTED}@ashbyhq.com>`,
    });
    // The fixed rules do not know this one, so the model is asked. Without a recorded answer it fails.
    post(p, { text: `The committee met on Tuesday. ${PLANTED}` });
    await vi.waitFor(
      () => {
        expect(c.took).toHaveLength(2);
      },
      { timeout: 30_000 },
    );
    const state = await tdb.pool.query<{ state: string }>(
      'SELECT state FROM applications WHERE id = $1',
      [p.application],
    );
    expect(state.rows).toEqual([{ state: 'rejected' }]);
    expect(c.objects.size).toBe(0);
    expect(written).toContain('job mail sorted');
    for (const word of [PLANTED, p.address, 'ashbyhq', 'committee'])
      expect(written).not.toContain(word);
  }, 60_000);

  it(
    'T-1014 AC 9: keeps up with 20 messages a second',
    async () => {
      const people = await Promise.all(Array.from({ length: 10 }, person));
      const already = c.took.length;
      const total = PER_SECOND * SECONDS;
      for (let i = 0; i < total; i++) {
        const p = people[i % people.length];
        if (p !== undefined)
          post(p, {
            text: `${REJECTED} ${'x'.repeat(20_000)}`,
          });
        await new Promise((r) => setTimeout(r, 1_000 / PER_SECOND));
      }
      await vi.waitFor(
        () => {
          expect(c.took).toHaveLength(already + total);
        },
        { timeout: 60_000, interval: 100 },
      );
      const kept = await tdb.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM email_events WHERE source = 'forwarded' AND user_id = ANY($1)",
        [people.map((p) => p.id)],
      );
      expect(kept.rows).toEqual([{ n: total }]);
      const took = c.took.slice(already).sort((a, b) => a - b);
      const at = (q: number) => took[Math.floor((took.length - 1) * q)] ?? 0;
      vi.restoreAllMocks();
      process.stdout.write(
        `mail load: ${String(total)} messages, median ${String(at(0.5))} ms, p95 ${String(at(0.95))} ms, slowest ${String(at(1))} ms\n`,
      );
      expect(at(1)).toBeLessThan(60_000);
    },
    60_000 + SECONDS * 3_000,
  );
});
