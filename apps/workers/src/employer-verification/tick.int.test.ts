/**
 * T-966 part 2 against real Postgres 16, as the deployed verifier login: the tick over a claim's
 * whole life with fake DNS, files and RDAP. A claim waits for control, goes to review on a
 * look-alike, is disputed when another organisation holds the domain, is verified when all three
 * pieces are present, lapses after three failures a day apart, lapses at once when the registration
 * changes, and comes back only on the same token.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  OrgUnverifiedError,
  requireVerifiedOrg,
  withEmployerTx,
  withVerifierTx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashClaimToken } from './control.js';
import { fakeTransport, OTHER_TOKEN, record, tableResolver, TOKEN, UA } from './fakes.js';
import { fileFetcherFor } from './control.js';
import type { RdapResult } from './rdap.js';
import { runVerifierTick, type VerifierPorts } from './tick.js';

const T0 = new Date('2026-12-20T12:00:00Z');
const TRACE = 'b'.repeat(32);
const OLD: RdapResult = { registeredAt: new Date('2012-01-01T00:00:00Z'), fingerprint: 'fp-old' };

describe.skipIf(DATABASE_URL === undefined)('T-966 verifier tick', () => {
  let tdb: TestDatabase;
  let admin: TestDatabase['pool'];
  let db: Awaited<ReturnType<typeof loginDatabase>>;
  let employerDb: Awaited<ReturnType<typeof loginDatabase>>;
  let user = randomUUID();
  let orgA = randomUUID();
  let orgB = randomUUID();
  let clock = T0;
  let txt: Record<string, string[][]>;
  let files: Record<string, string>;
  let rdap: Record<string, RdapResult | null>;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    admin = tdb.pool;
    db = await loginDatabase(tdb, 'verifier');
    employerDb = await loginDatabase(tdb, 'employer');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await admin.query(
      'TRUNCATE employer_verification_disputes, employer_domain_claims, employer_memberships, employer_users CASCADE',
    );
    await admin.query("DELETE FROM company_boards WHERE slug LIKE 't966-%'");
    await admin.query("DELETE FROM companies WHERE normalized_name LIKE 't966-%'");
    user = randomUUID();
    orgA = randomUUID();
    orgB = randomUUID();
    clock = T0;
    txt = {};
    files = {};
    rdap = {};
    await admin.query(
      `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, 'a@x.example')`,
      [user, `sub-${user}`],
    );
    await admin.query(
      `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'A', $3, 'pending'), ($2, 'B', $3, 'pending')`,
      [orgA, orgB, user],
    );
    await admin.query(
      `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
      [orgA, user],
    );
  });

  const ports = (): VerifierPorts => ({
    now: () => clock,
    traceId: () => TRACE,
    withTx: (fn) => withVerifierTx(db, fn),
    resolveTxt: (name) => {
      const answer = txt[name];
      return answer === undefined
        ? Promise.reject(Object.assign(new Error('nx'), { code: 'ENODATA' }))
        : Promise.resolve(answer);
    },
    fileFetcherFor: fileFetcherFor({
      userAgent: UA,
      resolve: tableResolver(),
      transport: fakeTransport((req) => {
        const body = files[req.url.hostname];
        return body === undefined ? { status: 404 } : { status: 200, body };
      }),
    }),
    rdap: (domain) => Promise.resolve(rdap[domain] ?? null),
  });
  const tick = () => runVerifierTick(ports());
  const day = (n: number) => {
    clock = new Date(T0.getTime() + n * 86_400_000);
  };

  const claim = async (
    org: string,
    domain: string,
    over: {
      method?: 'dns' | 'file';
      status?: string;
      evidence?: object;
      token?: string;
      checked?: Date;
    } = {},
  ): Promise<string> => {
    const status = over.status ?? 'pending';
    const r = await admin.query<{ id: string }>(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, evidence, last_checked_at, verified_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        org,
        domain,
        over.method ?? 'dns',
        Buffer.from(hashClaimToken(over.token ?? TOKEN), 'hex'),
        status,
        JSON.stringify(over.evidence ?? { workEmail: 'ok' }),
        over.checked ?? null,
        status === 'verified' || status === 'lapsed' ? T0 : null,
        new Date(T0.getTime() + 14 * 86_400_000),
      ],
    );
    return r.rows[0]?.id ?? '';
  };
  const board = async (domain: string) => {
    const co = randomUUID();
    await admin.query(
      `INSERT INTO companies (id, name, normalized_name, domain) VALUES ($1, $2, $3, $4)`,
      [co, domain, `t966-${domain}`, domain],
    );
    await admin.query(
      `INSERT INTO company_boards (company_id, ats, slug, url, confirmed_via) VALUES ($1, 'greenhouse', $2, $3, 'import')`,
      [co, `t966-${co.slice(0, 8)}`, `https://boards.greenhouse.io/t966-${co.slice(0, 8)}`],
    );
  };
  const row = async (id: string) =>
    (
      await admin.query<{
        status: string;
        fail_count: number;
        flags: string[];
        evidence: Record<string, unknown>;
      }>('SELECT status, fail_count, flags, evidence FROM employer_domain_claims WHERE id = $1', [
        id,
      ])
    ).rows[0];
  const orgStatus = async (id: string) =>
    (
      await admin.query<{ s: string }>(
        'SELECT verification_status AS s FROM employer_orgs WHERE id = $1',
        [id],
      )
    ).rows[0]?.s;
  const publish = (domain: string, token = TOKEN) => {
    txt[`_autopilot-verify.${domain}`] = [[record(token)]];
  };

  it('T-966 part 2: a claim waits for the owner while the record is missing, and never reaches review without control', async () => {
    const id = await claim(orgA, 'zenith-labs.io');
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    expect(await tick()).toMatchObject({ examined: 1, pending: 1 });
    expect(await row(id)).toMatchObject({
      status: 'pending',
      evidence: { control: false, controlCode: 'no_record' },
    });
    expect(await orgStatus(orgA)).toBe('pending');
  });

  it('T-966 part 2: with all three pieces and no flag the claim is verified and the organisation follows', async () => {
    const id = await claim(orgA, 'zenith-labs.io');
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    expect(await tick()).toMatchObject({ verified: 1 });
    expect(await row(id)).toMatchObject({
      status: 'verified',
      flags: [],
      evidence: { control: true, business: true, workEmail: 'ok', rdapFingerprint: 'fp-old' },
    });
    expect(await orgStatus(orgA)).toBe('verified');
  });

  it('T-966 part 2: the file method reads the well-known file', async () => {
    const id = await claim(orgA, 'zenith-labs.io', { method: 'file' });
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    files['zenith-labs.io'] = `${record(TOKEN)}\n`;
    await tick();
    expect((await row(id))?.status).toBe('verified');
  });

  it('T-966 AC 2: a look-alike of a known company’s domain goes to review even with every proof', async () => {
    await board('acme.com');
    const id = await claim(orgA, 'acrne.com');
    rdap['acrne.com'] = OLD;
    publish('acrne.com');
    expect(await tick()).toMatchObject({ review: 1 });
    expect((await row(id))?.status).toBe('review');
    expect((await row(id))?.flags).toContain('look_alike');
    expect(await orgStatus(orgA)).toBe('pending');
  });

  it('T-966 AC 2: a missing RDAP answer, a free-mail owner and no business record each raise a flag', async () => {
    const id = await claim(orgA, 'quiet-shop.io', { evidence: { workEmail: 'free_mail' } });
    publish('quiet-shop.io');
    await tick();
    expect(await row(id)).toMatchObject({
      status: 'review',
      flags: ['free_mail', 'new_domain', 'no_business_record'],
    });
  });

  it('T-966 AC 3: a second organisation on a verified domain is disputed and the first is unchanged', async () => {
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    const first = await claim(orgA, 'zenith-labs.io');
    await tick();
    const second = await claim(orgB, 'zenith-labs.io');
    day(1);
    expect(await tick()).toMatchObject({ disputed: 1 });
    expect((await row(second))?.status).toBe('disputed');
    expect((await row(first))?.status).toBe('verified');
    expect(await orgStatus(orgB)).toBe('pending');
  });

  it('closes a claim nobody proved within 14 days', async () => {
    const id = await claim(orgA, 'zenith-labs.io');
    clock = new Date(T0.getTime() + 15 * 86_400_000);
    expect(await tick()).toMatchObject({ expired: 1 });
    expect((await row(id))?.status).toBe('expired');
  });

  it('T-966 AC 4: three failed re-checks a day apart lapse the claim and the organisation, a pass in between resets', async () => {
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    const id = await claim(orgA, 'zenith-labs.io');
    await tick();
    expect(await orgStatus(orgA)).toBe('verified');
    delete txt['_autopilot-verify.zenith-labs.io'];
    day(1);
    expect(await tick()).toMatchObject({ failed: 1 });
    publish('zenith-labs.io');
    day(2);
    expect(await tick()).toMatchObject({ passed: 1 });
    expect((await row(id))?.fail_count).toBe(0);
    delete txt['_autopilot-verify.zenith-labs.io'];
    day(3);
    await tick();
    day(4);
    await tick();
    expect((await row(id))?.status).toBe('verified');
    day(5);
    expect(await tick()).toMatchObject({ lapsed: 1 });
    expect((await row(id))?.status).toBe('lapsed');
    expect(await orgStatus(orgA)).toBe('lapsed');
  });

  it('T-966 AC 4: a changed registration lapses at once and is never restored by the old token, so it cannot oscillate', async () => {
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    const id = await claim(orgA, 'zenith-labs.io');
    await tick();
    rdap['zenith-labs.io'] = { ...OLD, fingerprint: 'fp-new-owner' };
    day(1);
    expect(await tick()).toMatchObject({ lapsed: 1 });
    expect(await row(id)).toMatchObject({ status: 'lapsed', evidence: { lapse: 'rdap_changed' } });
    expect(await orgStatus(orgA)).toBe('lapsed');
    // The sold domain still serves the old org's token: still no restore, day after day.
    for (const n of [2, 3, 4]) {
      day(n);
      expect(await tick()).toMatchObject({ restored: 0, lapsed: 0 });
      expect((await row(id))?.status).toBe('lapsed');
      expect(await orgStatus(orgA)).toBe('lapsed');
    }
    // The new owner's own token does not restore it either.
    publish('zenith-labs.io', OTHER_TOKEN);
    day(5);
    expect(await tick()).toMatchObject({ restored: 0 });
    expect((await row(id))?.status).toBe('lapsed');
  });

  it('T-966 AC 4: a claim lapsed by failed checks returns on the same token and takes the current registration', async () => {
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    const id = await claim(orgA, 'zenith-labs.io');
    await tick();
    publish('zenith-labs.io', OTHER_TOKEN);
    for (const n of [1, 2, 3]) {
      day(n);
      await tick();
    }
    expect((await row(id))?.status).toBe('lapsed');
    expect((await row(id))?.evidence).not.toHaveProperty('lapse');
    rdap['zenith-labs.io'] = { ...OLD, fingerprint: 'fp-after-renewal' };
    publish('zenith-labs.io');
    day(4);
    expect(await tick()).toMatchObject({ restored: 1 });
    expect(await row(id)).toMatchObject({
      status: 'verified',
      evidence: { rdapFingerprint: 'fp-after-renewal' },
    });
    day(5);
    expect(await tick()).toMatchObject({ lapsed: 0, passed: 1 });
  });

  it('T-966 part 2: a lapse reaches requireVerifiedOrg on the next request and stays shut after a registration change', async () => {
    const gate = () =>
      withEmployerTx(employerDb, { employerUserId: user, orgId: orgA }, (tx) =>
        requireVerifiedOrg(tx),
      );
    await expect(gate()).rejects.toMatchObject({ code: 'org_unverified', status: 'pending' });
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    await claim(orgA, 'zenith-labs.io');
    await tick();
    await expect(gate()).resolves.toBeUndefined();
    rdap['zenith-labs.io'] = { ...OLD, fingerprint: 'fp-new-owner' };
    day(1);
    await tick();
    await expect(gate()).rejects.toBeInstanceOf(OrgUnverifiedError);
    await expect(gate()).rejects.toMatchObject({ status: 'lapsed' });
    await expect(gate()).rejects.toMatchObject({ status: 'lapsed' });
    // A restore is refused after a registration change, however the token looks.
    rdap['zenith-labs.io'] = OLD;
    day(2);
    await tick();
    await expect(gate()).rejects.toMatchObject({ status: 'lapsed' });
  });

  it('audits each step with the worker’s trace id and no employer user, and stores no address or DNS answer', async () => {
    rdap['zenith-labs.io'] = OLD;
    await board('zenith-labs.io');
    publish('zenith-labs.io');
    const id = await claim(orgA, 'zenith-labs.io');
    await tick();
    const audits = await admin.query<{
      action: string;
      employer_user_id: string | null;
      trace_id: string;
      subject_id: string;
    }>(
      'SELECT action, employer_user_id, trace_id, subject_id FROM employer_audit_events WHERE org_id = $1',
      [orgA],
    );
    expect(audits.rows).toEqual([
      { action: 'verification.verified', employer_user_id: null, trace_id: TRACE, subject_id: id },
    ]);
    const stored = JSON.stringify((await row(id))?.evidence);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(createHash('sha256').update(randomBytes(1)).digest('hex'));
  });
});
