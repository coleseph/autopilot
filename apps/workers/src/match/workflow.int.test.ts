/**
 * T-309 part 2 match workflow (real Postgres 16 + pgvector + DBOS, in-process): title and vector
 * recall, hard filters, knockouts, idempotent upserts, the profile ownership check, and DBOS
 * checkpoints that hold no user data (TM-DB-06). Part 3: the rerank step over a scripted model.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originHook, originIt } from '@autopilot/observability/testing';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { randomUUID } from 'node:crypto';
import { SEND_APPROVAL_VERSION } from '@autopilot/contracts';
import {
  enqueueMatchRefresh,
  enqueueOnboardingMatches,
  listMatches,
  writeGrant,
  requestMatchRefresh,
  type DataAccess,
} from '@autopilot/db';
import {
  confirmTermsForTest,
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createEmbedder,
  createGateway,
  createMemoryLedger,
  createReplayEmbeddingTransport,
  EMBEDDING_MODEL,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { profileQueryText, registerMatchProfile } from './workflow.js';

const it = originIt(vitestIt);

const A = randomUUID();
const B = randomUUID();
const NOW = new Date('2026-12-19T12:00:00Z');
/** Every attempt of a failing step, without the waits between them. */
const QUICK = { intervalSeconds: 0.01, maxIntervalSeconds: 0.01 };
const SKILL_MARKER = 'Zyxwvutsk';
const REASON_MARKER = 'Qmodelreasonq';

/** Scripted model: every listed ref gets fit 0 with a marked reason, plus one invented ref. */
function scriptedRerank(seen: TransportRequest[]): ModelTransport {
  return {
    kind: 'replay',
    send(req) {
      seen.push(req);
      const refs = [...req.user.matchAll(/^(j[0-9]+) \|/gmu)].map((m) => m[1] ?? '');
      const results = [
        ...refs.map((ref) => ({ ref, fit: 0, reason: `${REASON_MARKER} for ${ref}` })),
        { ref: 'j19', fit: 1, reason: 'invented' },
      ];
      return Promise.resolve({
        text: JSON.stringify({ results }),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
      });
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-309 match workflow', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let workflow: ReturnType<typeof registerMatchProfile>;
  let reranking: ReturnType<typeof registerMatchProfile>;
  let lanes: ReturnType<typeof registerMatchProfile>;
  let consented: ReturnType<typeof registerMatchProfile>;
  const answer: { current: 'granted' | 'declined' | 'unreadable' } = { current: 'granted' };
  let crashing: ReturnType<typeof registerMatchProfile>;
  /** From this `now()` call on, counted from 1, the `crashing` copy throws; 0 is never. */
  let crashAt = 0;
  const modelRequests: TransportRequest[] = [];
  const embedder = createEmbedder({
    consent: allowAllConsent(),
    transport: createReplayEmbeddingTransport(),
    ledger: createMemoryLedger(),
  });
  let profileA = '';
  let titleBackend = '';
  let titleOther = '';
  const jobs: Record<string, string> = {};

  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';

  const addJob = async (
    key: string,
    o: {
      titleId: string;
      remote?: string;
      compMax?: number | null;
      closed?: boolean;
      reqs?: string[];
      knockout?: string;
    },
  ) => {
    const id = await one(
      `INSERT INTO jobs (title, title_id, seniority, remote_type, comp_min, comp_max, comp_currency,
                         posted_at, first_seen_at, last_seen_at, closed_at, terms_flags, enrich_status, enrich_level)
       VALUES ($1, $2, 'senior', $3, $4, $5, 'USD', $6, $6, $6, $7, $8, 'done', 'full') RETURNING id`,
      [
        `Job ${key}`,
        o.titleId,
        o.remote ?? 'remote',
        o.compMax === null ? null : 170_000,
        o.compMax === undefined ? 210_000 : o.compMax,
        new Date(NOW.getTime() - 2 * 86_400_000),
        o.closed ? NOW : null,
        JSON.stringify(TEST_TERMS_FLAGS),
      ],
    );
    for (const r of o.reqs ?? ['Python', 'PostgreSQL', 'Kubernetes'])
      await q(
        "INSERT INTO job_requirements (job_id, kind, text, route, required) VALUES ($1, 'skill', $2, 'test', true)",
        [id, r],
      );
    if (o.knockout)
      await q("INSERT INTO job_knockouts (job_id, kind, detail) VALUES ($1, $2, 'test')", [
        id,
        o.knockout,
      ]);
    jobs[key] = id;
    return id;
  };

  const run = (userId: string, profileId: string, wf = workflow) =>
    wf.run({ userId, profileId }, { workflowId: `t-${randomUUID()}` });
  const rows = (profileId: string, userId = A) =>
    data.withUserTx(userId, (tx) => listMatches(tx, userId, profileId));

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
      data = await loginDataAccess(tdb, 'worker', { max: 4 });
      for (const [id, n] of [
        [A, 'a'],
        [B, 'b'],
      ] as const)
        await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          id,
          `w_${n}${id.slice(0, 6)}`,
          `${n}@x.test`,
        ]);
      const fam = await one(
        "INSERT INTO title_families (name, track) VALUES ('T-309 family', 'tech') RETURNING id",
      );
      titleBackend = await one(
        "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Backend Engineer', 'backend engineer', $1) RETURNING id",
        [fam],
      );
      titleOther = await one(
        "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Platform Engineer', 'platform engineer', $1) RETURNING id",
        [fam],
      );
      const senior = await one(
        "INSERT INTO seniority_levels (key, label, rank) VALUES ('senior', 'Senior', 3) ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label RETURNING id",
      );
      profileA = await one(
        "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'Backend', true) RETURNING id",
        [A],
      );
      await q(
        'INSERT INTO profile_titles (user_id, profile_id, title_id, seniority_level_id) VALUES ($1, $2, $3, $4)',
        [A, profileA, titleBackend, senior],
      );
      await q(
        `INSERT INTO profile_preferences (user_id, profile_id, comp_floor, comp_target, comp_currency,
         locations, work_modes, relocation_ok, visa_sponsorship_needed)
       VALUES ($1, $2, 150000, 190000, 'USD', '[]'::jsonb, ARRAY['remote','hybrid'], false, true)`,
        [A, profileA],
      );
      for (const s of ['Python', 'PostgreSQL', 'Kubernetes', SKILL_MARKER])
        await q('INSERT INTO skills (user_id, name) VALUES ($1, $2)', [A, s]);

      await addJob('good', { titleId: titleBackend });
      await addJob('knockout', { titleId: titleBackend, knockout: 'no_sponsorship' });
      await addJob('lowpay', { titleId: titleBackend, compMax: 120_000 });
      await addJob('closed', { titleId: titleBackend, closed: true });
      await addJob('unrelated', { titleId: titleOther, reqs: ['Swift'] });
      // A job under another title whose vector equals the profile's query vector: vector recall only.
      const vecJob = await addJob('vector', { titleId: titleOther });
      const [vec] = (
        await embedder.embed(
          'userQuery',
          { userId: A },
          [
            profileQueryText(
              ['Backend Engineer'],
              ['Kubernetes', 'PostgreSQL', 'Python', SKILL_MARKER],
            ),
          ],
          'query',
        )
      ).vectors;
      await q(
        'INSERT INTO job_embeddings (job_id, model, vector, content_hash) VALUES ($1, $2, $3::vector, $4)',
        [vecJob, EMBEDDING_MODEL, `[${(vec ?? []).join(',')}]`, 'h'],
      );

      configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
      workflow = registerMatchProfile({ data, embedder, now: () => NOW }, 'test');
      const gateway = createGateway({
        consent: allowAllConsent(),
        transport: scriptedRerank(modelRequests),
        ledger: createMemoryLedger(),
      });
      reranking = registerMatchProfile(
        { data, embedder, gateway, consent: allowAllConsent(), now: () => NOW },
        'rerank',
      );
      const consent = {
        isGranted: () =>
          answer.current === 'unreadable'
            ? Promise.reject(new Error('down'))
            : Promise.resolve(answer.current === 'granted'),
      };
      consented = registerMatchProfile(
        {
          data,
          retry: QUICK,
          now: () => NOW,
          consent,
          embedder: createEmbedder({
            consent,
            transport: createReplayEmbeddingTransport(),
            ledger: createMemoryLedger(),
          }),
          gateway: createGateway({
            consent,
            transport: scriptedRerank(modelRequests),
            ledger: createMemoryLedger(),
          }),
        },
        'consent',
      );
      lanes = registerMatchProfile(
        {
          data,
          embedder,
          now: () => NOW,
          lane: {
            readyAdapters: new Set(['greenhouse']),
            routeOpen: () => Promise.resolve(true),
          },
        },
        'lanes',
      );
      // T-956 part 5: a run whose every attempt dies inside its scoring transaction, before it saves.
      crashing = registerMatchProfile(
        {
          data,
          retry: QUICK,
          embedder,
          now: () => {
            if (crashAt === 1) throw new Error('injected crash');
            if (crashAt > 1) crashAt -= 1;
            return NOW;
          },
        },
        'crashing',
      );
      await launchEngine();
    }),
    60_000,
  );
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('recalls by title and vector, filters, knocks out, and scores', async () => {
    const out = await run(A, profileA);
    expect(out).toMatchObject({
      status: 'done',
      scored: 2,
      knockedOut: 1,
      filtered: 1,
      vectorRecall: true,
    });
    const r = await rows(profileA);
    const by = new Map(r.map((m) => [m.jobId, m]));
    expect(by.get(jobs['good'] ?? '')).toMatchObject({ status: 'scored' });
    expect(by.get(jobs['good'] ?? '')?.score).toBeGreaterThan(80);
    expect(by.get(jobs['knockout'] ?? '')).toMatchObject({ status: 'knocked_out', score: 0 });
    expect(by.get(jobs['vector'] ?? '')).toMatchObject({ status: 'scored' });
    for (const k of ['lowpay', 'closed', 'unrelated']) expect(by.has(jobs[k] ?? '')).toBe(false);

    const stored = await q<{
      components: Record<string, unknown>;
      explanation: string;
      policy_version: string;
      weights_version: string;
      lane: string | null;
    }>(
      'SELECT components, explanation, policy_version, weights_version, lane FROM matches WHERE job_id = $1',
      [jobs['knockout']],
    );
    // No board, so no ATS: the provisional lane is Manual (T-310, kept by lane policy v2).
    expect(stored.rows[0]).toMatchObject({
      policy_version: 'lane-v2',
      weights_version: 'fit-w1',
      lane: 'manual',
    });
    expect(stored.rows[0]?.explanation).toMatch(/^Ruled out: requires no visa sponsorship/u);
    expect(stored.rows[0]?.components).toHaveProperty('requirementCoverage');
    expect(stored.rows[0]?.components).toHaveProperty('knockouts');
  });

  it('stores a lane, its reasons and the policy version on every match (T-310 AC 3)', async () => {
    const lanesOf = async () =>
      new Map(
        (
          await q<{ job_id: string; lane: string; lane_reasons: string[]; policy_version: string }>(
            'SELECT job_id, lane, lane_reasons, policy_version FROM matches WHERE profile_id = $1',
            [profileA],
          )
        ).rows.map((r) => [r.job_id, r] as const),
      );
    const good = jobs['good'] ?? '';
    const board = await one(
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', 't310-board', 'import') RETURNING id",
    );
    await q('UPDATE jobs SET board_id = $1 WHERE id = $2', [board, good]);
    await q("UPDATE profiles SET autonomy = 'auto' WHERE id = $1", [profileA]);

    await run(A, profileA, lanes);
    let byJob = await lanesOf();
    for (const m of byJob.values()) {
      expect(m.policy_version).toBe('lane-v2');
      expect(['auto', 'one_tap', 'manual']).toContain(m.lane);
    }
    // T-956: no approval yet and nobody has confirmed this system's terms: one click, with both
    // reasons. A job with no board is still done by hand.
    expect(byJob.get(good)).toMatchObject({
      lane: 'one_tap',
      lane_reasons: ['terms_need_person', 'review_chosen'],
    });
    expect(byJob.get(jobs['vector'] ?? '')).toMatchObject({ lane: 'manual' });
    expect(byJob.get(jobs['vector'] ?? '')?.lane_reasons).toContain('ats_unsupported');

    // The terms are confirmed and the person approves this profile: provisionally Auto, with no
    // reason. The form is not read yet; the draft step and the send check place again.
    await confirmTermsForTest(tdb, 'greenhouse');
    const web = await loginDataAccess(tdb, 'app');
    await web.withUserTx(A, (tx) =>
      writeGrant(tx, A, {
        approvalId: randomUUID(),
        textVersion: SEND_APPROVAL_VERSION,
        scope: {
          profileIds: [profileA],
          dailyLimit: 5,
          minFit: 100,
          excludedCompanyIds: [],
          answerGroups: ['contact'],
        },
        client: 'web',
        at: new Date(),
      }),
    );
    await web.close();
    await run(A, profileA, lanes);
    byJob = await lanesOf();
    expect(byJob.get(good)).toMatchObject({ lane: 'auto', lane_reasons: [] });
    // The approval asks for a fit of 100, so the placer (placer.int.test.ts) reserves nothing here.
    expect(await run(A, profileA, lanes)).toMatchObject({ status: 'done', placed: 0 });
    expect((await q('SELECT 1 FROM applications WHERE user_id = $1', [A])).rowCount).toBe(0);

    // A check only the person can pass stopped a run on that board three days ago.
    const app = await one(
      "INSERT INTO applications (user_id, profile_id, job_id, ats, state, lane, submitted_at) VALUES ($1,$2,$3,'greenhouse','queued','auto',$4) RETURNING id",
      [A, profileA, good, new Date(NOW.getTime() - 3 * 86_400_000).toISOString()],
    );
    await q(
      "INSERT INTO attempt_traces (user_id, application_id, runtime, outcome, challenge_detected, started_at) VALUES ($1,$2,'extension','aborted',true,$3)",
      [A, app, new Date(NOW.getTime() - 3 * 86_400_000).toISOString()],
    );
    await run(A, profileA, lanes);
    byJob = await lanesOf();
    expect(byJob.get(good)).toMatchObject({ lane: 'one_tap', lane_reasons: ['interactive_check'] });

    // The default deployment settings read the T-959 switch, which is closed for everyone; a
    // profile with no choice of its own is reviewed.
    await q('UPDATE profiles SET autonomy = NULL WHERE id = $1', [profileA]);
    await run(A, profileA);
    byJob = await lanesOf();
    expect(byJob.get(good)?.lane_reasons).toEqual(
      expect.arrayContaining(['review_chosen', 'system_not_open']),
    );
    await q('DELETE FROM send_approval_profiles WHERE user_id = $1', [A]);
    await q('DELETE FROM send_approvals WHERE user_id = $1', [A]);
    await q('DELETE FROM attempt_traces WHERE user_id = $1', [A]);
    await q('DELETE FROM applications WHERE user_id = $1', [A]);
    await q('UPDATE jobs SET board_id = NULL WHERE id = $1', [good]);
  });

  it('T-956 part 5: matches stored under lane-v1 are re-placed by the profile’s next run, and nothing the person did is undone', async () => {
    const good = jobs['good'] ?? '';
    const vector = jobs['vector'] ?? '';
    // The state before the deploy: every match of the profile carries a lane-v1 decision.
    await q(
      "UPDATE matches SET policy_version = 'lane-v1', lane = 'one_tap', lane_reasons = ARRAY['form_not_checked', 'auto_not_confirmed'] WHERE profile_id = $1",
      [profileA],
    );
    // The person skipped one job and queued another themselves.
    await q(
      "UPDATE matches SET status = 'skipped', skip_reason = 'skip_not_a_fit' WHERE profile_id = $1 AND job_id = $2",
      [profileA, vector],
    );
    const own = await one(
      "INSERT INTO applications (user_id, profile_id, job_id, ats, state, lane) VALUES ($1, $2, $3, 'greenhouse', 'queued', 'one_tap') RETURNING id",
      [A, profileA, good],
    );
    const stale = () =>
      q<{ n: number }>(
        "SELECT count(*)::int AS n FROM matches WHERE profile_id = $1 AND policy_version <> 'lane-v2'",
        [profileA],
      );
    expect((await stale()).rows[0]?.n).toBeGreaterThan(0);

    // A match that has since fallen out of both recall sets (W2), weak under the new rules and
    // stored as Auto by the old ones (W3 condition 1, AC 2).
    const unrelated = jobs['unrelated'] ?? '';
    await q(
      "INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version) VALUES ($1, $2, $3, 10, 'scored', 'auto', '{}', 'lane-v1')",
      [A, profileA, unrelated],
    );
    await q("UPDATE profiles SET fit_threshold = 60, autonomy = 'auto' WHERE id = $1", [profileA]);

    // A run that dies in the middle leaves nothing half-placed; the next run finishes the work.
    // The third reading of the clock is inside `score_save`, after the facts are loaded.
    crashAt = 3;
    await expect(run(A, profileA, crashing)).rejects.toThrow('injected crash');
    crashAt = 0;
    expect((await stale()).rows[0]?.n).toBeGreaterThan(0);
    expect(await run(A, profileA, crashing)).toMatchObject({ status: 'done', placed: 0 });
    expect((await stale()).rows[0]?.n).toBe(0);
    const weak = await q<{ status: string; lane: string; lane_reasons: string[] }>(
      'SELECT status, lane, lane_reasons FROM matches WHERE profile_id = $1 AND job_id = $2',
      [profileA, unrelated],
    );
    // No longer Auto, so the placer cannot reserve it, and it says why. It stays in the queue.
    expect(weak.rows[0]).toMatchObject({ status: 'scored' });
    expect(weak.rows[0]?.lane).not.toBe('auto');
    expect(weak.rows[0]?.lane_reasons).toContain('weak_match');
    expect(
      (await q('SELECT 1 FROM applications WHERE user_id = $1 AND job_id = $2', [A, unrelated]))
        .rowCount,
    ).toBe(0);
    expect((await q('SELECT 1 FROM needs_you_items WHERE user_id = $1', [A])).rowCount).toBe(0);
    const after = await q<{ status: string; skip_reason: string | null; lane_reasons: string[] }>(
      'SELECT status, skip_reason, lane_reasons FROM matches WHERE profile_id = $1 AND job_id = $2',
      [profileA, vector],
    );
    // The person's skip survives; only the lane decision is new, in lane-v2 codes.
    expect(after.rows[0]).toMatchObject({ status: 'skipped', skip_reason: 'skip_not_a_fit' });
    expect(after.rows[0]?.lane_reasons).not.toContain('form_not_checked');
    // The application the person queued is neither skipped, demoted nor promoted by re-placement.
    expect((await q('SELECT state, lane FROM applications WHERE id = $1', [own])).rows[0]).toEqual({
      state: 'queued',
      lane: 'one_tap',
    });
    expect(
      (await q('SELECT 1 FROM application_events WHERE application_id = $1', [own])).rowCount,
    ).toBe(0);
    // A second run changes nothing more.
    const snapshot = () =>
      q(
        'SELECT job_id, status, lane, lane_reasons, policy_version FROM matches WHERE profile_id = $1 ORDER BY job_id',
        [profileA],
      );
    const first = (await snapshot()).rows;
    await run(A, profileA);
    expect((await snapshot()).rows).toEqual(first);
    await q('DELETE FROM applications WHERE id = $1', [own]);
    await q('DELETE FROM matches WHERE profile_id = $1 AND job_id = $2', [profileA, unrelated]);
    await q('UPDATE profiles SET fit_threshold = NULL, autonomy = NULL WHERE id = $1', [profileA]);
    await q(
      "UPDATE matches SET status = 'scored', skip_reason = NULL WHERE profile_id = $1 AND job_id = $2",
      [profileA, vector],
    );
  });

  it('reranks the scored top jobs only and stores the model reason (part 3)', async () => {
    const before = (await rows(profileA)).find((m) => m.jobId === jobs['good'])?.score ?? 0;
    const out = await reranking.run(
      { userId: A, profileId: profileA },
      { workflowId: `t-${randomUUID()}` },
    );
    expect(out).toMatchObject({ status: 'done', scored: 2, knockedOut: 1, reranked: 2 });
    expect(modelRequests).toHaveLength(1);
    const user = modelRequests[0]?.user ?? '';
    // S1 titles and skills only; the knocked-out job never goes to the model.
    expect(user).toContain('Backend Engineer');
    expect(user).toContain(SKILL_MARKER);
    expect(user).not.toContain('190000');
    expect(user).not.toContain('Job knockout');
    expect(user).toMatch(/<untrusted id="[a-f0-9]{16}" field="jobs">/u);

    const stored = await q<{
      job_id: string;
      components: { rerank: { value: number; note: string } };
    }>('SELECT job_id, components FROM matches WHERE profile_id = $1 AND status = $2', [
      profileA,
      'scored',
    ]);
    expect(stored.rows).toHaveLength(2);
    for (const r of stored.rows) {
      expect(r.components.rerank.value).toBe(0);
      expect(r.components.rerank.note).toMatch(new RegExp(`^${REASON_MARKER} for j[12]$`, 'u'));
    }
    const after = (await rows(profileA)).find((m) => m.jobId === jobs['good'])?.score ?? 0;
    expect(after).toBeLessThan(before);
    const ko = (await rows(profileA)).find((m) => m.jobId === jobs['knockout']);
    expect(ko).toMatchObject({ status: 'knocked_out', score: 0 });
  });

  it('T-924: without AI consent it matches on titles and keywords, calls no model, and goes back to full after a grant', async () => {
    modelRequests.length = 0;
    answer.current = 'declined';
    expect(await run(A, profileA, consented)).toMatchObject({
      status: 'done',
      scored: 1,
      knockedOut: 1,
      reranked: 0,
      vectorRecall: false,
    });
    expect(modelRequests).toHaveLength(0);
    answer.current = 'unreadable';
    await expect(run(A, profileA, consented)).rejects.toThrow(/could not read the AI consent/u);
    answer.current = 'granted';
    // T-979: the earlier test left a kept answer for one job; only the other is asked again.
    expect(await run(A, profileA, consented)).toMatchObject({ vectorRecall: true, reranked: 1 });
  });

  it('T-979 AC 1, 2, 4: a second run asks the model nothing, a new job costs one line, the kept answer stays', async () => {
    await run(A, profileA, reranking);
    modelRequests.length = 0;
    expect(await run(A, profileA, reranking)).toMatchObject({ reranked: 0 });
    expect(modelRequests).toHaveLength(0);
    const answered = async () =>
      (
        await q<{ job_id: string; note: string }>(
          "SELECT job_id, components -> 'rerank' ->> 'note' AS note FROM matches WHERE profile_id = $1 AND status = 'scored'",
          [profileA],
        )
      ).rows;
    for (const r of await answered()) expect(r.note).toMatch(new RegExp(REASON_MARKER, 'u'));

    const fresh = await addJob('fresh', { titleId: titleBackend });
    expect(await run(A, profileA, reranking)).toMatchObject({ reranked: 1 });
    expect(modelRequests).toHaveLength(1);
    const lines = [...(modelRequests[0]?.user ?? '').matchAll(/^j[0-9]+ \|/gmu)];
    expect(lines).toHaveLength(1);
    const after = await answered();
    expect(after).toHaveLength(3);
    for (const r of after) expect(r.note).toMatch(new RegExp(REASON_MARKER, 'u'));
    expect(after.map((r) => r.job_id)).toContain(fresh);
    // Leave the shared fixtures as they were for the tests that follow.
    await q('DELETE FROM matches WHERE job_id = $1', [fresh]);
    await q('DELETE FROM job_requirements WHERE job_id = $1', [fresh]);
    await q('DELETE FROM jobs WHERE id = $1', [fresh]);
  });

  it('is idempotent, and marks a match filtered when the preferences change', async () => {
    await run(A, profileA);
    expect(await rows(profileA)).toHaveLength(3);
    const company = await one(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    );
    await q('UPDATE jobs SET company_id = $1 WHERE id = $2', [company, jobs['good']]);
    await q(
      'UPDATE profile_preferences SET excluded_company_ids = ARRAY[$1::uuid] WHERE profile_id = $2',
      [company, profileA],
    );
    await run(A, profileA);
    const good = (await rows(profileA)).find((m) => m.jobId === jobs['good']);
    expect(good).toMatchObject({ status: 'filtered', score: null });
    const reason = await q<{ skip_reason: string }>(
      'SELECT skip_reason FROM matches WHERE job_id = $1',
      [jobs['good']],
    );
    expect(reason.rows[0]?.skip_reason).toBe('company_excluded');
  });

  it("skips another user's profile and writes nothing for them", async () => {
    const before = await q<{ n: number }>('SELECT count(*)::int AS n FROM matches');
    expect(await run(B, profileA)).toEqual({ status: 'skipped' });
    const after = await q<{ n: number }>('SELECT count(*)::int AS n FROM matches');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    expect(await rows(profileA, B)).toEqual([]);
  });

  it('keeps user data out of DBOS checkpoints (TM-DB-06)', async () => {
    const dump = await q<{ t: string }>(
      "SELECT string_agg(coalesce(output, '') || coalesce(error, ''), ' ') AS t FROM dbos.operation_outputs",
    );
    const text = dump.rows[0]?.t ?? '';
    expect(text).not.toContain(SKILL_MARKER);
    expect(text).not.toContain('190000');
    expect(text).not.toContain('Ruled out');
    expect(text).not.toContain(REASON_MARKER);
  });

  it('coalesces refresh requests per profile and bucket in the outbox', async () => {
    for (let i = 0; i < 3; i++)
      await data.withUserTx(A, (tx) =>
        enqueueMatchRefresh(tx, A, profileA, '2026-12-19T12', testTraceOrigin()),
      );
    await data.withUserTx(A, (tx) =>
      enqueueMatchRefresh(tx, A, profileA, '2026-12-19T13', testTraceOrigin()),
    );
    const res = await q<{ payload: unknown }>(
      "SELECT payload FROM outbox WHERE topic = 'workflow.match_profile' ORDER BY idempotency_key",
    );
    expect(res.rows).toEqual([
      {
        payload: {
          userId: A,
          profileId: profileA,
          trace: {
            traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
          },
        },
      },
      {
        payload: {
          userId: A,
          profileId: profileA,
          trace: {
            traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
          },
        },
      },
    ]);
  });

  describe('T-705 part 1: refresh bookkeeping', () => {
    const profileState = async (id: string) =>
      (
        await q<{
          requested: Date | null;
          enqueued: Date | null;
          matched: Date | null;
        }>(
          `SELECT match_requested_at AS requested, match_enqueued_at AS enqueued,
                  last_matched_at AS matched FROM profiles WHERE id = $1`,
          [id],
        )
      ).rows[0];

    it("records the run's start on the database clock as last_matched_at", async () => {
      await q('UPDATE profiles SET last_matched_at = NULL WHERE id = $1', [profileA]);
      const before = (await q<{ t: Date }>('SELECT now() AS t')).rows[0]?.t ?? new Date(0);
      await run(A, profileA);
      const after = (await q<{ t: Date }>('SELECT now() AS t')).rows[0]?.t ?? new Date(0);
      const matched = (await profileState(profileA))?.matched ?? null;
      expect(matched).not.toBeNull();
      expect(matched?.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(matched?.getTime()).toBeLessThanOrEqual(after.getTime());
    });

    it('never moves last_matched_at backwards', async () => {
      const future = new Date(Date.now() + 3_600_000);
      await q('UPDATE profiles SET last_matched_at = $2 WHERE id = $1', [profileA, future]);
      await run(A, profileA);
      expect((await profileState(profileA))?.matched?.getTime()).toBe(future.getTime());
      await q('UPDATE profiles SET last_matched_at = NULL WHERE id = $1', [profileA]);
    });

    it("removes the profile's matches on a job that closed since the last run", async () => {
      await run(A, profileA);
      const good = jobs['good'] ?? '';
      expect((await rows(profileA)).some((m) => m.jobId === good)).toBe(true);
      await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [good]);
      try {
        await run(A, profileA);
        expect((await rows(profileA)).some((m) => m.jobId === good)).toBe(false);
      } finally {
        await q('UPDATE jobs SET closed_at = NULL WHERE id = $1', [good]);
      }
    });

    it('keeps a match an application points to when its job closes, and the run succeeds', async () => {
      await run(A, profileA);
      const applied = jobs['vector'] ?? '';
      const matchId = await one('SELECT id FROM matches WHERE profile_id = $1 AND job_id = $2', [
        profileA,
        applied,
      ]);
      expect(matchId).not.toBe('');
      const app = await one(
        "INSERT INTO applications (user_id, profile_id, state, lane, ats, job_id, match_id) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse', $3, $4) RETURNING id",
        [A, profileA, applied, matchId],
      );
      await q("UPDATE matches SET status = 'skipped' WHERE profile_id = $1 AND job_id = $2", [
        profileA,
        jobs['knockout'],
      ]);
      await q('UPDATE jobs SET closed_at = now() WHERE id = ANY($1::uuid[])', [
        [applied, jobs['knockout']],
      ]);
      try {
        expect(await run(A, profileA)).toMatchObject({ status: 'done' });
        const kept = await q('SELECT 1 FROM matches WHERE id = $1', [matchId]);
        expect(kept.rows).toHaveLength(1);
        // A skipped match on a closed job with no application goes (design section 6).
        expect((await rows(profileA)).some((m) => m.jobId === jobs['knockout'])).toBe(false);
      } finally {
        await q('DELETE FROM applications WHERE id = $1', [app]);
        await q('UPDATE jobs SET closed_at = NULL WHERE id = ANY($1::uuid[])', [
          [applied, jobs['knockout']],
        ]);
      }
    });

    it("stamps match_requested_at on the user's own active profiles only", async () => {
      const archived = await one(
        "INSERT INTO profiles (user_id, name, archived_at) VALUES ($1, 'Old', now()) RETURNING id",
        [A],
      );
      const other = await one(
        "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'B main', true) RETURNING id",
        [B],
      );
      expect(await data.withUserTx(A, (tx) => requestMatchRefresh(tx, A, []))).toBe(0);
      expect(await data.withUserTx(A, (tx) => requestMatchRefresh(tx, A, [other]))).toBe(0);
      expect(await data.withUserTx(A, (tx) => requestMatchRefresh(tx, A, 'all'))).toBe(1);
      expect((await profileState(profileA))?.requested).not.toBeNull();
      expect((await profileState(archived))?.requested).toBeNull();
      expect((await profileState(other))?.requested).toBeNull();
      // Under B's own transaction, A's profiles are not visible (RLS), so nothing is stamped.
      await q('UPDATE profiles SET match_requested_at = NULL WHERE id = $1', [profileA]);
      expect(await data.withUserTx(B, (tx) => requestMatchRefresh(tx, A, [profileA]))).toBe(0);
      expect((await profileState(profileA))?.requested).toBeNull();
    });

    it('enqueues onboarding once per profile ever and stamps match_enqueued_at', async () => {
      await q('UPDATE profiles SET match_enqueued_at = NULL WHERE id = $1', [profileA]);
      expect(
        await data.withUserTx(A, (tx) => enqueueOnboardingMatches(tx, A, testTraceOrigin())),
      ).toBe(1);
      const stamped = (await profileState(profileA))?.enqueued;
      expect(stamped).not.toBeNull();
      expect(
        await data.withUserTx(A, (tx) => enqueueOnboardingMatches(tx, A, testTraceOrigin())),
      ).toBe(0);
      // A repeat that enqueues nothing does not move the stamp.
      expect((await profileState(profileA))?.enqueued?.getTime()).toBe(stamped?.getTime());
      const keys = await q<{ k: string }>(
        "SELECT idempotency_key AS k FROM outbox WHERE idempotency_key LIKE '%:onboarding'",
      );
      expect(keys.rows).toEqual([{ k: `match_profile:${profileA}:onboarding` }]);
    });
  });
});
