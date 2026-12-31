/**
 * T-969 part 2: what the send check reads about the organisation, the employer terms, and what happens
 * to candidates when an organisation is no longer verified (docs/design/T-969.md section 12).
 */
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { OUTBOX_PAYLOADS } from '@autopilot/contracts';
import { employerTermsAccept } from './employer-applications.js';
import { employerClaimCreate } from './employer-claims.js';
import { inAppRecipient } from './in-app-delivery.js';
import { loadSendFacts } from './send-facts.js';
import { withEmployerTx } from './tx.js';
import { DATABASE_URL } from './__tests__/db.js';
import { ids, stateOf, TRACE } from './__tests__/employer-world.js';
import { refusal, useDeliveryWorld } from './__tests__/in-app-world.js';

const TOPIC = 'notify.employer_unverified';

describe.skipIf(DATABASE_URL === undefined)('T-969 the organisation at the send check', () => {
  const w = useDeliveryWorld();
  const q = (text: string, args: unknown[] = []) => w.world.admin.query(text, args);
  const claim = (days: number, status = 'verified') =>
    q(
      `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, verified_at, expires_at)
       VALUES ($1, $2, 'dns', $3, $4, now() - make_interval(days => $5), now() + interval '14 days')`,
      [
        ids.orgA,
        `d${randomUUID().slice(0, 8)}.test`,
        createHash('sha256').update(randomUUID()).digest(),
        status,
        days,
      ],
    );
  const recipient = () => w.asUser((tx) => inAppRecipient(tx, w.application));

  it('reads verification age, the test mark, the owner flag and the accepted terms fresh', async () => {
    await claim(400, 'lapsed');
    await claim(45);
    await claim(3);
    const stored = await q(
      'SELECT content_hash AS hash FROM employer_form_versions WHERE id = $1',
      [w.version],
    );
    const live = stored.rows[0] as { hash: string } | undefined;
    expect(live?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await recipient()).toEqual({
      orgId: ids.orgA,
      employerJobId: w.world.jobA,
      formVersionId: w.version,
      formHash: live?.hash,
      takingApplications: true,
      isTest: false,
      senderIsOwner: false,
      verifiedDaysAgo: 45,
      termsVersion: null,
    });
    await q(`UPDATE employer_orgs SET verification_status = 'lapsed', is_test = true`);
    await q(`INSERT INTO send_pilot_owner (pilot_user_id, set_by) VALUES ($1, 'test')`, [w.user]);
    expect(await recipient()).toMatchObject({
      takingApplications: false,
      isTest: true,
      senderIsOwner: true,
      verifiedDaysAgo: null,
    });
  });

  it('answers nothing to another user, or for a job from outside', async () => {
    const stranger = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      stranger,
      `w_${stranger}`,
      `${stranger}@c.test`,
    ]);
    expect(await w.as(stranger, (tx) => inAppRecipient(tx, w.application))).toBeNull();
    await q(`UPDATE employer_jobs SET status = 'checking', job_id = NULL WHERE id = $1`, [
      w.world.jobA,
    ]);
    expect(await recipient()).toBeNull();
  });

  it('the send facts carry the days since verification and the block list', async () => {
    await claim(45);
    const form = await q(
      `INSERT INTO form_schemas (ats, signature, schema, source, version)
       VALUES ('autopilot', $1, '{"ats":"autopilot","source":"native","fields":[]}', 'native', 1) RETURNING id`,
      [randomUUID()],
    );
    const company = await q(
      `INSERT INTO companies (name, normalized_name) VALUES ('Org A', 'org a') RETURNING id`,
    );
    const profile = await q(`INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id`, [
      w.user,
    ]);
    const id = (r: { rows: unknown[] }) => (r.rows[0] as { id: string }).id;
    await q('UPDATE jobs SET form_schema_id = $2, company_id = $3 WHERE id = $1', [
      w.publicJob,
      id(form),
      id(company),
    ]);
    await q('UPDATE applications SET profile_id = $2 WHERE id = $1', [w.application, id(profile)]);
    const facts = () =>
      w.asUser((tx) => loadSendFacts(tx, w.user, w.application, new Date(Date.now() - 1000)));
    expect(await facts()).toMatchObject({
      companyBlocked: false,
      employerOrg: { verifiedDaysAgo: 45 },
    });
    await q(
      `INSERT INTO candidate_visibility_blocks (user_id, company_id, source) VALUES ($1, $2, 'added')`,
      [w.user, id(company)],
    );
    await q(`UPDATE employer_orgs SET verification_status = 'lapsed'`);
    expect(await facts()).toMatchObject({
      companyBlocked: true,
      employerOrg: { verifiedDaysAgo: null },
    });
  });

  it('an owner accepts a terms version once; a recruiter cannot, and a version never goes back', async () => {
    const accept = (user: string, version: number) =>
      withEmployerTx(w.world.db, { employerUserId: user, orgId: ids.orgA }, (tx) =>
        employerTermsAccept(tx, { version, traceId: TRACE }),
      );
    await expect(accept(ids.a2, 1)).rejects.toThrow();
    expect(await accept(ids.a1, 2)).toBe(true);
    expect(await accept(ids.a1, 2)).toBe(false);
    expect(await accept(ids.a1, 1)).toBe(false);
    expect(await recipient()).toMatchObject({ termsVersion: 2 });
    const audit = await q(
      `SELECT employer_user_id AS u, subject_id AS v FROM employer_audit_events
        WHERE action = 'org.terms_accepted' AND created_at >= $1`,
      [w.world.mark],
    );
    expect(audit.rows).toEqual([{ u: ids.a1, v: '2' }]);
  });

  it('an owner who did not create the organisation can accept the terms and claim a domain', async () => {
    await q(`UPDATE employer_memberships SET role = 'owner' WHERE employer_user_id = $1`, [ids.a2]);
    await q(`UPDATE employer_orgs SET verification_status = 'unverified' WHERE id = $1`, [
      ids.orgA,
    ]);
    const scope = { employerUserId: ids.a2, orgId: ids.orgA };
    expect(
      await withEmployerTx(w.world.db, scope, (tx) =>
        employerTermsAccept(tx, { version: 1, traceId: TRACE }),
      ),
    ).toBe(true);
    const created = await withEmployerTx(w.world.db, scope, (tx) =>
      employerClaimCreate(
        tx,
        {
          domain: 'second-owner.test',
          method: 'dns',
          tokenHash: createHash('sha256').update('t').digest(),
        },
        TRACE,
      ),
    );
    expect(created.kind).toBe('created');
    const org = await q('SELECT verification_status AS s FROM employer_orgs WHERE id = $1', [
      ids.orgA,
    ]);
    expect(org.rows).toEqual([{ s: 'pending' }]);
  });

  it('the employer role cannot write its own terms, test mark or status', async () => {
    await withEmployerTx(w.world.db, { employerUserId: ids.a1, orgId: ids.orgA }, async (tx) => {
      for (const set of ['terms_version = 9', 'is_test = true', `verification_status = 'verified'`])
        expect(await stateOf(tx, sql.raw(`UPDATE employer_orgs SET ${set}`)), set).toBe('42501');
    });
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-969 AC 7: verification lapses', () => {
  const w = useDeliveryWorld();
  const q = (text: string, args: unknown[] = []) => w.world.admin.query(text, args);
  const status = (s: string) =>
    q('UPDATE employer_orgs SET verification_status = $2 WHERE id = $1', [ids.orgA, s]);
  const notices = async () =>
    (
      await q('SELECT user_id, payload FROM outbox WHERE user_id = $1 AND topic = $2', [
        w.user,
        TOPIC,
      ])
    ).rows as { user_id: string; payload: unknown }[];

  it('T-969 AC 7: the job stops taking applications and a candidate with an open one is told once', async () => {
    await w.send();
    await status('lapsed');
    const told = await notices();
    expect(told).toEqual([
      { user_id: w.user, payload: { userId: w.user, applicationId: w.application, count: 1 } },
    ]);
    expect(OUTBOX_PAYLOADS[TOPIC].safeParse(told[0]?.payload).success).toBe(true);
    // Another change that is not a lapse, or the same one again, says nothing more.
    await status('lapsed');
    await status('rejected');
    expect(await notices()).toHaveLength(1);
    const second = await w.another();
    expect(await refusal(w.send({ applicationId: second }))).toBe('org_not_verified');
  });

  it('T-969 AC 7: a withdrawn or finished application, and another organisation, give no notice', async () => {
    await w.send();
    await q(`UPDATE employer_orgs SET verification_status = 'lapsed' WHERE id = $1`, [ids.orgB]);
    expect(await notices()).toEqual([]);
    await w.asUser((tx) => w.step(tx, 'withdraw'));
    await status('lapsed');
    expect(await notices()).toEqual([]);
  });
});
