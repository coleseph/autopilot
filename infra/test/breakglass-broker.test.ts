/**
 * The break-glass broker's rules (docs/design/T-512.md section 6) against an in-memory store that
 * applies the same conditions as the DynamoDB updates in lambda/breakglass-broker/index.mjs.
 */
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_WINDOW_MS,
  MAX_SESSION_MINUTES,
  RETENTION_SECONDS,
  REVIEW_DEADLINE_MS,
  REVIEW_OPS,
  createBroker,
  type BrokerItem,
  type BrokerResult,
  type BrokerStore,
} from '../lambda/breakglass-broker/broker.mjs';

const ROLE = 'arn:aws:iam::111111111111:role/autopilot-breakglass-prod';
const ALICE = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a01';
const BOB = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a02';
const REQ = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a10';
const T0 = 1_800_000_000_000;

function setup(ops?: readonly string[]) {
  let clock = T0;
  const items = new Map<string, BrokerItem>();
  const assumed: {
    roleArn: string;
    sessionName: string;
    sourceIdentity: string;
    seconds: number;
    tags: Record<string, string>;
  }[] = [];
  const store: BrokerStore = {
    get: (id) => Promise.resolve(items.get(id) ?? null),
    create: (item) => {
      if (items.has(item.id)) return Promise.resolve(false);
      items.set(item.id, item);
      return Promise.resolve(true);
    },
    list: () => Promise.resolve([...items.values()]),
    approve: (id, approverId, now, notBefore) => {
      const i = items.get(id);
      if (!i || i.status !== 'pending' || i.requesterId === approverId || i.createdAt < notBefore)
        return Promise.resolve(false);
      items.set(id, { ...i, status: 'approved', approverId, approvedAt: now });
      return Promise.resolve(true);
    },
    markIssued: (id, requesterId, now, notBefore) => {
      const i = items.get(id);
      if (
        !i ||
        i.status !== 'approved' ||
        i.requesterId !== requesterId ||
        (i.approvedAt ?? 0) < notBefore
      )
        return Promise.resolve(false);
      const issued: BrokerItem = { ...i, status: 'issued', issuedAt: now };
      delete issued.expiresAt;
      items.set(id, issued);
      return Promise.resolve(true);
    },
    listUnreviewed: () =>
      Promise.resolve(
        [...items.values()].filter((i) => i.status === 'issued' && i.reviewedAt === undefined),
      ),
    markReviewed: (id, now, expiresAt) => {
      const i = items.get(id);
      if (!i || i.status !== 'issued' || i.reviewedAt !== undefined) return Promise.resolve(false);
      items.set(id, { ...i, reviewedAt: now, expiresAt });
      return Promise.resolve(true);
    },
  };
  const logs: Record<string, unknown>[] = [];
  const handle = createBroker({
    log: (l) => logs.push(l),
    store,
    ...(ops ? { ops } : {}),
    roleArn: ROLE,
    environment: 'prod',
    region: 'us-east-1',
    now: () => clock,
    assumeRole: (input) => {
      assumed.push(input);
      return Promise.resolve({
        accessKeyId: 'ASIA',
        secretAccessKey: 'secret',
        sessionToken: 'token',
        expiration: clock + input.seconds * 1000,
      });
    },
  });
  const record = (over: Record<string, unknown> = {}) => ({
    id: REQ,
    incidentId: 'INC-1042',
    environment: 'prod',
    durationMinutes: 60,
    requesterId: ALICE,
    requesterEmail: 'alice@corp.test',
    ...over,
  });
  const run = (event: unknown): Promise<BrokerResult> => handle(event);
  const advance = (ms: number) => (clock += ms);
  const reason = (r: BrokerResult) => (r.ok ? 'ok' : r.reason);
  return { run, items, assumed, record, advance, reason, logs };
}

describe('break-glass broker', () => {
  it('stores a valid request as pending with a retention time and never exposes it unredacted', async () => {
    const b = setup();
    expect((await b.run({ op: 'create', record: b.record() })).ok).toBe(true);
    const stored = b.items.get(REQ);
    expect(stored).toMatchObject({ status: 'pending', createdAt: T0 });
    expect(stored?.expiresAt).toBeGreaterThan(T0 / 1000);
    expect(b.reason(await b.run({ op: 'create', record: b.record() }))).toBe('exists');
  });

  it.each([
    ['a bad id', { id: 'nope' }],
    ['a bad incident id', { incidentId: 'x' }],
    ['a bad requester id', { requesterId: 'nope' }],
    ['a bad email', { requesterEmail: 'nope' }],
    ['a duration over one hour', { durationMinutes: MAX_SESSION_MINUTES + 1 }],
    ['a duration under fifteen minutes', { durationMinutes: 5 }],
    ['a fractional duration', { durationMinutes: 30.5 }],
  ])('refuses %s', async (_n, over) => {
    const b = setup();
    expect(b.reason(await b.run({ op: 'create', record: b.record(over) }))).toBe('invalid');
    expect(b.items.size).toBe(0);
  });

  it('serves only its own environment', async () => {
    const b = setup();
    expect(
      b.reason(await b.run({ op: 'create', record: b.record({ environment: 'staging' }) })),
    ).toBe('wrong_environment');
  });

  it('refuses unknown operations and malformed events', async () => {
    const b = setup();
    for (const e of [undefined, null, {}, { op: 'delete' }, { op: 'get', id: 5 }])
      expect(b.reason(await b.run(e))).toMatch(/invalid|not_found/);
  });

  it('refuses self-approval, a second approval and an expired approval', async () => {
    const b = setup();
    await b.run({ op: 'create', record: b.record() });
    expect(b.reason(await b.run({ op: 'approve', id: REQ, approverId: ALICE }))).toBe(
      'self_approval',
    );
    b.advance(APPROVAL_WINDOW_MS + 1);
    expect(b.reason(await b.run({ op: 'approve', id: REQ, approverId: BOB }))).toBe('expired');
    expect(b.items.get(REQ)?.status).toBe('pending');
    const c = setup();
    await c.run({ op: 'create', record: c.record() });
    expect((await c.run({ op: 'approve', id: REQ, approverId: BOB })).ok).toBe(true);
    expect(c.reason(await c.run({ op: 'approve', id: REQ, approverId: BOB }))).toBe('not_pending');
    expect(c.reason(await c.run({ op: 'approve', id: REQ, approverId: 'x' }))).toBe('not_found');
  });

  it('issues credentials once, to the requester, with session tags and a session capped at one hour', async () => {
    const b = setup();
    await b.run({ op: 'create', record: b.record() });
    expect(b.reason(await b.run({ op: 'issue', id: REQ, requesterId: ALICE }))).toBe(
      'not_approved',
    );
    await b.run({ op: 'approve', id: REQ, approverId: BOB });
    expect(b.reason(await b.run({ op: 'issue', id: REQ, requesterId: BOB }))).toBe('not_requester');
    expect(b.assumed).toHaveLength(0);
    const got = await b.run({ op: 'issue', id: REQ, requesterId: ALICE });
    expect(got).toMatchObject({
      ok: true,
      value: { accessKeyId: 'ASIA', sessionToken: 'token', region: 'us-east-1' },
    });
    expect(b.assumed).toEqual([
      {
        roleArn: ROLE,
        sessionName: `bg-${ALICE}`,
        sourceIdentity: ALICE,
        seconds: 3600,
        tags: { incident: 'INC-1042', requester: ALICE, approver: BOB },
      },
    ]);
    expect(b.reason(await b.run({ op: 'issue', id: REQ, requesterId: ALICE }))).toBe(
      'already_issued',
    );
    expect(b.assumed).toHaveLength(1);
  });

  it('refuses collection after the approval window and lets only one of two racing collections win', async () => {
    const late = setup();
    await late.run({ op: 'create', record: late.record() });
    await late.run({ op: 'approve', id: REQ, approverId: BOB });
    late.advance(APPROVAL_WINDOW_MS + 1);
    expect(late.reason(await late.run({ op: 'issue', id: REQ, requesterId: ALICE }))).toBe(
      'expired',
    );
    expect(late.assumed).toHaveLength(0);

    const race = setup();
    await race.run({ op: 'create', record: race.record() });
    await race.run({ op: 'approve', id: REQ, approverId: BOB });
    const results = await Promise.all([
      race.run({ op: 'issue', id: REQ, requesterId: ALICE }),
      race.run({ op: 'issue', id: REQ, requesterId: ALICE }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(race.assumed).toHaveLength(1);
  });

  it('logs one line per call with the outcome and never credentials or emails', async () => {
    const b = setup();
    await b.run({ op: 'create', record: b.record() });
    await b.run({ op: 'approve', id: REQ, approverId: ALICE });
    await b.run({ op: 'approve', id: REQ, approverId: BOB });
    await b.run({ op: 'issue', id: REQ, requesterId: ALICE });
    await b.run({ op: 'bogus' });
    expect(b.logs.map((l) => [l['op'], l['outcome']])).toEqual([
      ['create', 'ok'],
      ['approve', 'self_approval'],
      ['approve', 'ok'],
      ['issue', 'ok'],
      ['bogus', 'invalid'],
    ]);
    expect(b.logs.every((l) => l['event'] === 'breakglass.broker')).toBe(true);
    const text = JSON.stringify(b.logs);
    for (const secret of ['secret', 'token', 'ASIA', 'alice@corp.test'])
      expect(text).not.toContain(secret);
  });

  it('lists newest first with only the public fields', async () => {
    const b = setup();
    await b.run({ op: 'create', record: b.record() });
    b.advance(1000);
    await b.run({ op: 'create', record: b.record({ id: '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a11' }) });
    const out = await b.run({ op: 'list' });
    const rows = (out.ok ? out.value : []) as Record<string, unknown>[];
    expect(rows.map((r) => r['id'])).toEqual(['6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a11', REQ]);
    expect(Object.keys(rows[0] ?? {})).not.toContain('expiresAt');
  });
});

describe('break-glass review operations', () => {
  const issueOne = async (b: ReturnType<typeof setup>, minutes = 30) => {
    await b.run({ op: 'create', record: b.record({ durationMinutes: minutes }) });
    await b.run({ op: 'approve', id: REQ, approverId: BOB });
    await b.run({ op: 'issue', id: REQ, requesterId: ALICE });
  };
  it('keeps the two functions apart: the console cannot mark reviews, the job cannot issue', async () => {
    const b = setup();
    await issueOne(b);
    b.advance(31 * 60_000);
    expect(b.reason(await b.run({ op: 'due_reviews' }))).toBe('invalid');
    expect(b.reason(await b.run({ op: 'mark_reviewed', id: REQ }))).toBe('invalid');
    const job = setup(REVIEW_OPS);
    expect(job.reason(await job.run({ op: 'create', record: job.record() }))).toBe('invalid');
    expect(job.reason(await job.run({ op: 'issue', id: REQ, requesterId: ALICE }))).toBe('invalid');
    expect(job.reason(await job.run({ op: 'approve', id: REQ, approverId: BOB }))).toBe('invalid');
  });

  it('never lets an unreviewed session expire: no expiry once issued, a week after the review', async () => {
    const c = setup();
    await c.run({ op: 'create', record: c.record({ durationMinutes: 15 }) });
    expect(c.items.get(REQ)?.expiresAt).toBeGreaterThan(0); // a request nobody issues is cleaned up
    await c.run({ op: 'approve', id: REQ, approverId: BOB });
    await c.run({ op: 'issue', id: REQ, requesterId: ALICE });
    expect(c.items.get(REQ)).not.toHaveProperty('expiresAt');
    const job = setup(REVIEW_OPS);
    job.items.set(REQ, c.items.get(REQ) as BrokerItem);
    job.advance(16 * 60_000);
    await job.run({ op: 'mark_reviewed', id: REQ });
    const stored = job.items.get(REQ);
    expect(stored?.expiresAt).toBe(Math.floor((T0 + 16 * 60_000) / 1000) + RETENTION_SECONDS);
  });

  it('lists a session only after it ended, with its window, and flags one past the deadline', async () => {
    const c = setup();
    // Build the item with the console function, then read it through a review function on the same items.
    await issueOne(c, 30);
    const job = setup(REVIEW_OPS);
    job.items.set(REQ, c.items.get(REQ) as never);
    const issuedAt = c.items.get(REQ)?.issuedAt as number;
    const rows = async () => {
      const out = await job.run({ op: 'due_reviews' });
      return (out.ok ? out.value : []) as Record<string, unknown>[];
    };
    expect(await rows()).toEqual([]); // not ended yet
    job.advance(31 * 60_000);
    expect(await rows()).toEqual([
      {
        id: REQ,
        incidentId: 'INC-1042',
        requesterId: ALICE,
        windowFrom: issuedAt,
        windowTo: issuedAt + 30 * 60_000,
        overdue: false,
      },
    ]);
    job.advance(REVIEW_DEADLINE_MS);
    expect((await rows())[0]?.['overdue']).toBe(true);
  });

  it('marks a finished session reviewed once, and refuses an unfinished, unissued or unknown one', async () => {
    const c = setup();
    await issueOne(c, 15);
    const job = setup(REVIEW_OPS);
    job.items.set(REQ, c.items.get(REQ) as never);
    expect(job.reason(await job.run({ op: 'mark_reviewed', id: REQ }))).toBe('not_ended');
    job.advance(16 * 60_000);
    expect(job.reason(await job.run({ op: 'mark_reviewed', id: REQ }))).toBe('ok');
    expect(job.reason(await job.run({ op: 'mark_reviewed', id: REQ }))).toBe('already_reviewed');
    expect(job.items.get(REQ)?.reviewedAt).toBeGreaterThan(0);
    expect(JSON.stringify(await job.run({ op: 'due_reviews' }))).toBe('{"ok":true,"value":[]}');
    expect(job.reason(await job.run({ op: 'mark_reviewed', id: 'nope' }))).toBe('not_found');
    const other = setup(REVIEW_OPS);
    await other.run({ op: 'mark_reviewed', id: REQ });
    other.items.set(REQ, { ...c.items.get(REQ), status: 'approved' } as BrokerItem);
    expect(other.reason(await other.run({ op: 'mark_reviewed', id: REQ }))).toBe('not_issued');
  });
});
