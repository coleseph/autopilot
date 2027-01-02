/**
 * T-202 API integration tests against real Postgres 16 (RLS, constraints, advisory locks).
 * Skipped when DATABASE_URL is unset (see docs/design/T-003.md section 7).
 */
import { createCatalogService } from '../catalog/service.js';
import { createJobSearchService } from '../job-search/service.js';
import { createApplicationsService } from '../applications/service';
import { createDrizzleFilesRepo } from '../files/drizzle-repo';
import { createFilesService } from '../files/service';
import { MemoryObjectStore } from '../../test/files-doubles';
import { randomUUID } from 'node:crypto';
import { applications, flagSharedMailbox, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
  TEST_TERMS_FLAGS,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import type { Principal } from '../deps';
import { createTestAuth } from '../../test/auth-helpers';
import { fakeGuestOffer, fakeNotifications, fakeStart } from '../../test/helpers';
import {
  fakeAnswers,
  fakeCopySheet,
  fakeExperience,
  fakeEvents,
  fakeInterviews,
  fakeExtension,
  fakeStepFill,
  fakeInsights,
  fakeVisibility,
  fakeNeedsYou,
  fakeQueue,
  fakeBilling,
  fakeNotify,
  fakeOutreach,
  fakeIntroAnswers,
  fakePractice,
  fakeAgents,
  fakeAutoAttempt,
  fakeExtensionSend,
  fakeOnboarding,
  fakeGmail,
  fakePrivacy,
  fakeSendApproval,
  fakeCurrentEmployer,
  fakeRoleMarks,
  fakeSavedSearches,
  fakeCompanyPages,
  testConfig,
} from '../../test/helpers';
import { createProfilesService } from './service';
import { createSupportService } from '../support/service';
import { createVoiceService } from '../voice/service';
import { createAiConsentService } from '../ai-consent/service';
import { createPreferencesService } from '../preferences/service';
import { assertCompanyCooldown } from './usage';
import { INHERITANCE_SEED } from '@autopilot/core';

const A = randomUUID();
const B = randomUUID();
const CSRF = 'csrf-1';

describe.skipIf(DATABASE_URL === undefined)('T-202 profiles API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const intentIds = new Map<string, string>();
  const titleIds: string[] = [];
  let companyId = '';
  const jobIds: string[] = [];

  const hdr = (user: string, authAgeSeconds = 0) => ({
    'x-test-user': user,
    'x-csrf-token': CSRF,
    'x-test-auth-age': String(authAgeSeconds),
  });
  const call = (user: string, method: string, url: string, body?: object, authAge = 0) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: hdr(user, authAge),
      ...(body ? { payload: body } : {}),
    });
  const mk = async (user: string, name: string, extra: object = {}) => {
    const res = await call(user, 'POST', '/v1/profiles', { name, ...extra });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ id: string; isDefault: boolean; name: string }>();
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app', { max: 8 });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}`,
        `${n}@example.com`,
      ]);
    for (const i of INHERITANCE_SEED) {
      const r = await tdb.pool.query<{ id: string }>(
        `INSERT INTO question_intents (key, version, label, risk_class, sensitivity, inheritance_rule)
         VALUES ($1, 1, $1, $2, $3, $4) RETURNING id`,
        [i.key, i.risk, i.sensitivity, i.rule],
      );
      intentIds.set(i.key, r.rows[0]?.id ?? '');
    }
    const fam = await tdb.pool.query<{ id: string }>(
      "INSERT INTO title_families (name, track) VALUES ('T-202 test family', 'tech') RETURNING id",
    );
    for (const t of ['t202 backend engineer', 't202 platform engineer']) {
      const r = await tdb.pool.query<{ id: string }>(
        'INSERT INTO title_catalog (title, normalized, family_id) VALUES ($1, $1, $2) RETURNING id',
        [t, fam.rows[0]?.id],
      );
      titleIds.push(r.rows[0]?.id ?? '');
    }
    const c = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    );
    companyId = c.rows[0]?.id ?? '';
    for (let i = 0; i < 2; i++) {
      const j = await tdb.pool.query<{ id: string }>(
        'INSERT INTO jobs (title, company_id, terms_flags) VALUES ($1, $2, $3::jsonb) RETURNING id',
        [`Job ${i}`, companyId, JSON.stringify(TEST_TERMS_FLAGS)],
      );
      jobIds.push(j.rows[0]?.id ?? '');
    }
    const filesRepo = createDrizzleFilesRepo(data);
    app = await buildApp(
      {
        config: testConfig(),
        db: {
          withUserTx: (u, fn) => data.withUserTx(u, fn),
          ping: () => Promise.resolve(),
        },
        profiles: createProfilesService(),
        privacy: fakePrivacy,
        onboarding: fakeOnboarding,
        auth: createTestAuth().services,
        support: createSupportService(),
        notifications: fakeNotifications,
        start: fakeStart,
        guestOffer: fakeGuestOffer,
        filesRepo,
        files: createFilesService({
          repo: filesRepo,
          store: new MemoryObjectStore(),
        }),
        voice: createVoiceService(),
        preferences: createPreferencesService(),
        aiConsent: createAiConsentService(),
        companyPages: fakeCompanyPages,
        sendApproval: fakeSendApproval,
        currentEmployer: fakeCurrentEmployer,
        roleMarks: fakeRoleMarks,
        savedSearches: fakeSavedSearches,
        catalog: createCatalogService(),
        jobSearch: createJobSearchService({
          cursor: Buffer.alloc(32, 1),
          filter: Buffer.alloc(32, 2),
        }),
        gmail: fakeGmail,
        answers: fakeAnswers,
        experience: fakeExperience,
        applications: createApplicationsService(),
        copySheet: fakeCopySheet,
        needsYou: fakeNeedsYou,
        insights: fakeInsights,
        visibility: fakeVisibility,
        events: fakeEvents,
        interviews: fakeInterviews,
        extension: fakeExtension,
        stepFill: fakeStepFill,
        queue: fakeQueue,
        billing: fakeBilling,
        outreach: fakeOutreach,
        notify: fakeNotify,
        practice: fakePractice,
        introAnswers: fakeIntroAnswers,
        agents: fakeAgents,
        autoAttempt: fakeAutoAttempt,
        extensionSend: fakeExtensionSend,
        logger: { error: () => undefined, warn: () => undefined, info: () => undefined },
        principals: {
          resolve: (h): Promise<Principal | null> => {
            const user = h['x-test-user'];
            if (typeof user !== 'string') return Promise.resolve(null);
            const age = Number(h['x-test-auth-age'] ?? 0);
            const authTime = Math.floor(Date.now() / 1000) - age;
            const pairing = h['x-test-pairing'];
            // A phone (T-906): no web session; its step-up comes from a grant.
            if (typeof pairing === 'string')
              return Promise.resolve({
                userId: user,
                audience: 'mobile',
                pairingId: pairing,
                authTime,
                stepUp: { at: authTime, method: 'passkey' },
              });
            return Promise.resolve({
              userId: user,
              audience: 'web',
              csrfToken: CSRF,
              authTime,
              sid: 'sid-1',
              idpUserId: `idp-${user}`,
              stepUp: { at: authTime, method: 'passkey' },
            });
          },
        },
      },
      {},
    );
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('T-701: title search runs in the user transaction and returns hits with their notices', async () => {
    const res = await call(A, 'GET', '/v1/catalog/titles?q=t202%20backend&limit=5');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ hits: { title: string; score?: number }[]; attributions: unknown[] }>();
    expect(body.hits.map((h) => h.title)).toContain('t202 backend engineer');
    expect(body.hits.every((h) => h.score === undefined)).toBe(true);
    expect((await call(A, 'GET', '/v1/catalog/titles?q=')).statusCode).toBe(400);
    expect((await call(A, 'GET', `/v1/catalog/titles?q=${'x'.repeat(121)}`)).statusCode).toBe(400);
  });

  it('creates profiles: first becomes default, names are unique, other users cannot see them', async () => {
    const p1 = await mk(A, 'Backend');
    expect(p1.isDefault).toBe(true);
    const p2 = await mk(A, 'Platform');
    expect(p2.isDefault).toBe(false);
    expect((await call(A, 'POST', '/v1/profiles', { name: 'backend' })).statusCode).toBe(409);
    expect((await call(B, 'GET', `/v1/profiles/${p1.id}`)).statusCode).toBe(404);
    expect((await call(B, 'GET', '/v1/profiles')).json<{ items: unknown[] }>().items).toHaveLength(
      0,
    );
  });

  it('answers a flagged account exactly as an unflagged one: same status, headers and body (CO-27)', async () => {
    const mine = await mk(A, 'Flag probe');
    const probes: [string, string, object?][] = [
      ['GET', '/v1/profiles'],
      ['GET', `/v1/profiles/${mine.id}`],
      ['GET', `/v1/profiles/${mine.id}/resolved`],
      ['GET', '/v1/catalog/titles?q=eng'],
      ['POST', '/v1/profiles', { name: 'flag probe' }],
    ];
    const snapshot = async () =>
      Promise.all(
        probes.map(async ([method, url, body]) => {
          const res = await call(A, method, url, body);
          const headers = Object.fromEntries(
            Object.entries(res.headers).filter(
              ([k]) =>
                !/^(date|x-request-id|x-trace-id|traceparent|x-ratelimit-.*|retry-after)$/i.test(k),
            ),
          );
          return {
            url,
            status: res.statusCode,
            headers,
            body: res.body.replaceAll(/"(createdAt|updatedAt|now|traceId)":"[^"]*"/g, ''),
          };
        }),
      );
    const before = await snapshot();
    expect(await data.withUserTx(A, (tx) => flagSharedMailbox(tx, A))).toBe(true);
    expect(await snapshot()).toEqual(before);
  });

  it('profile schemas expose no legal name, phone or address (S2)', async () => {
    const p = await mk(B, 'Identity');
    const got = (await call(B, 'GET', `/v1/profiles/${p.id}`)).json<Record<string, unknown>>();
    for (const k of ['legalName', 'phone', 'address', 'email', 'userId'])
      expect(got).not.toHaveProperty(k);
    for (const k of ['legalName', 'phone', 'address']) {
      const res = await call(B, 'PATCH', `/v1/profiles/${p.id}`, { [k]: 'x' });
      expect(res.statusCode).toBe(400);
    }
  });

  it('contact email override must be a plus-address of the account email (S2)', async () => {
    const p = await mk(B, 'Contact');
    const ok = await call(B, 'PATCH', `/v1/profiles/${p.id}`, {
      contactEmailOverride: 'b+backend@example.com',
    });
    expect(ok.statusCode, ok.body).toBe(200);
    for (const bad of ['someone@example.com', 'b@example.com', 'b+x@other.com'])
      expect(
        (await call(B, 'PATCH', `/v1/profiles/${p.id}`, { contactEmailOverride: bad })).statusCode,
      ).toBe(400);
  });

  it('DB and API reject fit_threshold 40 and daily_cap 50', async () => {
    const p = await mk(B, 'Ranges');
    expect((await call(B, 'PATCH', `/v1/profiles/${p.id}`, { fitThreshold: 40 })).statusCode).toBe(
      400,
    );
    expect((await call(B, 'PATCH', `/v1/profiles/${p.id}`, { dailyCap: 50 })).statusCode).toBe(400);
    for (const set of ['fit_threshold = 40', 'daily_cap = 50'])
      await expect(
        tdb.pool.query(`UPDATE profiles SET ${set} WHERE id = $1`, [p.id]),
      ).rejects.toMatchObject({
        code: '23514',
      });
  });

  it('PATCH autonomy=auto needs step-up and writes an audit event', async () => {
    const p = await mk(B, 'Autonomy');
    const stale = await call(B, 'PATCH', `/v1/profiles/${p.id}`, { autonomy: 'auto' }, 3600);
    expect(stale.statusCode).toBe(403);
    expect(stale.json<{ error: { code: string } }>().error.code).toBe('step_up_required');
    const fresh = await call(B, 'PATCH', `/v1/profiles/${p.id}`, { autonomy: 'auto' }, 10);
    expect(fresh.statusCode, fresh.body).toBe(200);
    const audit = await tdb.pool.query(
      "SELECT 1 FROM audit_events WHERE target_id = $1 AND action = 'profile.autonomy_changed'",
      [p.id],
    );
    expect(audit.rowCount).toBe(1);
    // Non-auto changes need no step-up.
    expect(
      (await call(B, 'PATCH', `/v1/profiles/${p.id}`, { autonomy: 'manual' }, 3600)).statusCode,
    ).toBe(200);
  });

  it('CO-22: granting and revoking Auto audit the web session id, so both correlate per session', async () => {
    const p = await mk(B, 'Autonomy session');
    expect(
      (await call(B, 'PATCH', `/v1/profiles/${p.id}`, { autonomy: 'auto' }, 10)).statusCode,
    ).toBe(200);
    expect(
      (await call(B, 'PATCH', `/v1/profiles/${p.id}`, { autonomy: 'one_tap' })).statusCode,
    ).toBe(200);
    const rows = await tdb.pool.query<{ session_id: string | null }>(
      "SELECT session_id FROM audit_events WHERE target_id = $1 AND action = 'profile.autonomy_changed' ORDER BY created_at",
      [p.id],
    );
    expect(rows.rows).toEqual([{ session_id: 'sid-1' }, { session_id: 'sid-1' }]);
  });

  it('T-906: from a phone, granting and revoking Auto audit the pairing as the session', async () => {
    const p = await mk(B, 'Autonomy phone');
    const pairing = '018f0000-0000-7000-8000-0000000000f1';
    const fromPhone = (autonomy: string) =>
      app.inject({
        method: 'PATCH',
        url: `/v1/profiles/${p.id}`,
        headers: { 'x-test-user': B, 'x-test-pairing': pairing, 'x-test-auth-age': '10' },
        payload: { autonomy },
      });
    expect((await fromPhone('auto')).statusCode).toBe(200);
    expect((await fromPhone('one_tap')).statusCode).toBe(200);
    const rows = await tdb.pool.query<{ session_id: string | null }>(
      "SELECT session_id FROM audit_events WHERE target_id = $1 AND action = 'profile.autonomy_changed' ORDER BY created_at",
      [p.id],
    );
    expect(rows.rows).toEqual([
      { session_id: `pair:${pairing}` },
      { session_id: `pair:${pairing}` },
    ]);
  });

  it('override on an account_only intent is rejected; on an overridable one it resolves to the override', async () => {
    const p = await mk(B, 'Overrides');
    const bad = await call(B, 'PUT', `/v1/profiles/${p.id}/overrides/legal_name`, {
      value: 'Someone Else',
    });
    expect(bad.statusCode).toBe(400);
    const good = await call(B, 'PUT', `/v1/profiles/${p.id}/overrides/salary_expectation`, {
      value: '180000',
    });
    expect(good.statusCode, good.body).toBe(200);
    const res = (await call(B, 'GET', `/v1/profiles/${p.id}/resolved`)).json<{
      intents: { key: string; kind: string }[];
      ignoredOverrides: string[];
    }>();
    expect(res.intents.find((i) => i.key === 'salary_expectation')?.kind).toBe('profile_override');
    expect(res.intents.find((i) => i.key === 'email')?.kind).toBe('account');
    // The account has no legal name yet, so the profile cannot supply one.
    expect(res.intents.find((i) => i.key === 'legal_name')?.kind).toBe('needs_you');
    expect(res.intents.find((i) => i.key === 'eeo_gender')).toMatchObject({ kind: 'needs_you' });
    expect((await call(B, 'GET', '/v1/profiles/' + p.id + '/resolved')).body).not.toContain(
      '180000',
    );
    // A stale override row on an account_only intent is ignored and reported.
    await tdb.pool.query(
      'INSERT INTO profile_answer_overrides (user_id, profile_id, intent_id, value, confirmed_at) VALUES ($1,$2,$3,$4, now())',
      [B, p.id, intentIds.get('phone'), '555'],
    );
    const again = (await call(B, 'GET', `/v1/profiles/${p.id}/resolved`)).json<{
      ignoredOverrides: string[];
    }>();
    expect(again.ignoredOverrides).toEqual(['phone']);
    expect(
      (await call(B, 'DELETE', `/v1/profiles/${p.id}/overrides/salary_expectation`)).json(),
    ).toEqual({
      deleted: true,
    });
  });

  it('duplicate copies titles and overrides, downgrades auto to one_tap and is not default', async () => {
    const p = await mk(A, 'Dup source');
    await call(A, 'PUT', `/v1/profiles/${p.id}/titles`, {
      titles: titleIds.map((titleId) => ({ titleId })),
    });
    await call(A, 'PUT', `/v1/profiles/${p.id}/overrides/notice_period`, { value: '2 weeks' });
    await call(A, 'PATCH', `/v1/profiles/${p.id}`, { autonomy: 'auto', dailyCap: 7 });
    const res = await call(A, 'POST', `/v1/profiles/${p.id}/duplicate`);
    expect(res.statusCode, res.body).toBe(200);
    const copy = res.json<{
      id: string;
      name: string;
      isDefault: boolean;
      autonomy: string;
      dailyCap: number;
      titles: unknown[];
    }>();
    expect(copy).toMatchObject({
      name: 'Dup source (copy)',
      isDefault: false,
      autonomy: 'one_tap',
      dailyCap: 7,
    });
    expect(copy.titles).toHaveLength(2);
    // Each title carries the catalog's text, so a screen can name it.
    expect(copy.titles.every((t) => typeof (t as { title: string }).title === 'string')).toBe(true);
    expect(copy.titles.every((t) => (t as { title: string }).title !== '')).toBe(true);
    const ov = await tdb.pool.query(
      'SELECT value, enc_value FROM profile_answer_overrides WHERE profile_id = $1',
      [copy.id],
    );
    expect(ov.rows).toEqual([{ value: '2 weeks', enc_value: null }]);
  });

  it('archive keeps applications; archiving the default promotes another; the last active cannot be archived', async () => {
    const x = await mk(B, 'Arch default'); // B already has other active profiles from earlier tests
    await call(B, 'POST', `/v1/profiles/${x.id}/make-default`);
    await tdb.pool.query(
      "INSERT INTO applications (user_id, profile_id, ats, state) VALUES ($1,$2,'greenhouse','queued')",
      [B, x.id],
    );
    const arch = await call(B, 'POST', `/v1/profiles/${x.id}/archive`);
    expect(arch.statusCode, arch.body).toBe(200);
    expect(arch.json<{ archivedAt: string | null }>().archivedAt).not.toBeNull();
    expect(
      (await tdb.pool.query('SELECT 1 FROM applications WHERE profile_id = $1', [x.id])).rowCount,
    ).toBe(1);
    const defaults = (await call(B, 'GET', '/v1/profiles'))
      .json<{ items: { isDefault: boolean }[] }>()
      .items.filter((i) => i.isDefault);
    expect(defaults).toHaveLength(1);
  });

  it('the last active profile cannot be archived', async () => {
    const C = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      C,
      'w_c',
      'c@example.com',
    ]);
    const only = await mk(C, 'Only');
    expect((await call(C, 'POST', `/v1/profiles/${only.id}/archive`)).statusCode).toBe(409);
  });

  it('max 10 active profiles; concurrent create at the limit yields one 409', async () => {
    const D = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
      D,
      'w_d',
      'd@example.com',
    ]);
    for (let i = 0; i < 8; i++) await mk(D, `P${i}`);
    const results = await Promise.all([
      call(D, 'POST', '/v1/profiles', { name: 'Race 1' }),
      call(D, 'POST', '/v1/profiles', { name: 'Race 2' }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 200]);
    const more = await Promise.all([
      call(D, 'POST', '/v1/profiles', { name: 'Over 1' }),
      call(D, 'POST', '/v1/profiles', { name: 'Over 2' }),
    ]);
    expect(more.map((r) => r.statusCode)).toEqual([409, 409]);
    // 9 active: exactly one of two concurrent creates fits.
    await call(
      D,
      'POST',
      `/v1/profiles/${(await call(D, 'GET', '/v1/profiles')).json<{ items: { id: string }[] }>().items[9]?.id ?? ''}/archive`,
    );
    const last = await Promise.all([
      call(D, 'POST', '/v1/profiles', { name: 'Last 1' }),
      call(D, 'POST', '/v1/profiles', { name: 'Last 2' }),
    ]);
    expect(last.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  describe('company cooldown and caps (AC 2, S1)', () => {
    let E = '';
    let p1 = '';
    let p2 = '';
    const apply = (user: string, profileId: string, jobId: string) =>
      data.withUserTx(user, async (tx) => {
        await assertCompanyCooldown(tx, user, { companyId }, new Date());
        return insertApplication(tx, user, profileId, jobId);
      });

    beforeAll(async () => {
      E = randomUUID();
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        E,
        'w_e',
        'e@example.com',
      ]);
      p1 = (await mk(E, 'Cool 1')).id;
      p2 = (await mk(E, 'Cool 2')).id;
    });

    it('second application to the same company from another profile within 7 days is rejected', async () => {
      await apply(E, p1, jobIds[0] ?? '');
      await expect(apply(E, p2, jobIds[1] ?? '')).rejects.toMatchObject({ code: 'conflict' });
      // Day 8: allowed again.
      await tdb.pool.query(
        "UPDATE applications SET created_at = now() - interval '8 days', submitted_at = now() - interval '8 days' WHERE user_id = $1",
        [E],
      );
      await expect(apply(E, p2, jobIds[1] ?? '')).resolves.toBeUndefined();
    });

    it('two concurrent applications to the same company: exactly one succeeds', async () => {
      const F = randomUUID();
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        F,
        'w_f',
        'f@example.com',
      ]);
      const a = (await mk(F, 'Race A')).id;
      const b = (await mk(F, 'Race B')).id;
      const results = await Promise.allSettled([
        apply(F, a, jobIds[0] ?? ''),
        apply(F, b, jobIds[1] ?? ''),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });

    it("duplicating a profile does not change the user's remaining daily allowance", async () => {
      const G = randomUUID();
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        G,
        'w_g',
        'g@example.com',
      ]);
      // On the paid plan (T-508), so the hard ceiling of 25 is the binding limit.
      await tdb.pool.query(
        `INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                                   voice_minutes_month, agent_drafts_week, stripe_subscription_id, source)
         VALUES ($1, 'pro', 1, 25, 100, 300, 20, 'sub_test_g', 'stripe')`,
        [G],
      );
      const src = (await mk(G, 'Caps', { dailyCap: 25, weeklyCap: 100 })).id;
      for (let i = 0; i < 20; i++)
        await seedApplication(tdb.pool, {
          userId: G,
          profileId: src,
          state: 'submitted',
          submittedAt: new Date(),
        });
      const allowance = async (id: string) =>
        (await call(G, 'GET', `/v1/profiles/${id}/resolved`)).json<{ allowance: { day: number } }>()
          .allowance.day;
      expect(await allowance(src)).toBe(5);
      const copy = (await call(G, 'POST', `/v1/profiles/${src}/duplicate`)).json<{ id: string }>()
        .id;
      expect(await allowance(copy)).toBe(5);
      expect(await allowance(src)).toBe(5);
    });
  });
});

async function insertApplication(
  tx: Parameters<Parameters<DataAccess['withUserTx']>[1]>[0],
  userId: string,
  profileId: string,
  jobId: string,
): Promise<void> {
  await tx
    .insert(applications)
    .values({ userId, profileId, jobId, ats: 'greenhouse', state: 'queued' });
}
