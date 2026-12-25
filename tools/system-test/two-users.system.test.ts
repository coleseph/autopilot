/**
 * T-810 journey 1: two users at once. Each signs in, onboards, imports a resume and accepts a match
 * on the same posting at the same time; then each sees only their own queue, applications, files,
 * facts and audit trail, and the other's ids answer 404 (never 403, which would confirm they exist).
 *
 * Proves: ASVS V8.2.2 and V8.3.1 at the system level (docs/security/asvs/), T-102 AC 2 (RLS under
 * the deployed logins), T-312 AC 1 (the queue is the profile owner's). Mutation recorded in the PR:
 * giving the API the superuser login (which bypasses RLS) makes the isolation step fail.
 */
import { ApiError } from '../../packages/contracts/src/index.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootSystem, haveDatabase, type System } from './harness.js';
import type { Api } from './session.js';
import { acceptAndDraft, onboard, postJobs, queued, type Onboarded } from './steps/user.js';

const run = describe.runIf(haveDatabase());

/** Resolves to the HTTP status a call fails with; throws if it succeeds. */
async function statusOf(call: Promise<unknown>): Promise<number> {
  try {
    await call;
  } catch (err) {
    if (err instanceof ApiError) return err.status;
    throw err;
  }
  throw new Error('the call succeeded');
}

interface Person {
  readonly email: string;
  readonly first: string;
  api?: Api | undefined;
  userId?: string | undefined;
  onboarded?: Onboarded | undefined;
  matchId?: string | undefined;
  applicationId?: string | undefined;
}

run('journey 1: two users at once (T-810)', () => {
  let sys: System | undefined;
  const a: Person = { email: 'avery@autopilot.test', first: 'Avery' };
  const b: Person = { email: 'blair@autopilot.test', first: 'Blair' };
  const need = (p: Person) => {
    if (p.api === undefined || p.onboarded === undefined)
      throw new Error('earlier steps did not run');
    return { api: p.api, on: p.onboarded };
  };

  beforeAll(async () => {
    sys = await bootSystem();
  }, 420_000);
  afterEach((t) => {
    if (t.task.result?.state === 'fail') sys?.dump();
  });
  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  it('1. both sign in as different accounts', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    for (const p of [a, b]) {
      const { api } = await sys.signInAs(p.email);
      p.api = api;
      p.userId = (await api.auth.me({})).userId;
    }
    expect(a.userId).toBeDefined();
    expect(b.userId).not.toBe(a.userId);
  });

  it('2. both onboard and import a resume at the same time', async () => {
    if (sys === undefined || a.api === undefined || b.api === undefined)
      throw new Error('earlier steps did not run');
    const s = sys;
    const [oa, ob] = await Promise.all(
      [a, b].map((p) => onboard(p.api as Api, s.pool, { first: p.first })),
    );
    a.onboarded = oa;
    b.onboarded = ob;
    expect(oa?.factIds.length).toBeGreaterThanOrEqual(4);
    expect(ob?.factIds.length).toBeGreaterThanOrEqual(4);
  });

  it('3. one posting reaches both queues; both accept at once and get their own drafts', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const s = sys;
    await postJobs(s.fixtures, s.pool, {
      board: 'twousers',
      company: 'Initrode',
      jobs: [{ id: '7100001', title: 'Senior Software Engineer' }],
    });
    for (const p of [a, b]) {
      const { api, on } = need(p);
      const q = await queued(api, s.pool, on.profileId, 1);
      p.matchId = q.items[0]?.matchId;
    }
    expect(a.matchId).toBeDefined();
    expect(b.matchId).not.toBe(a.matchId);
    const [appA, appB] = await Promise.all(
      [a, b].map((p) => acceptAndDraft(need(p).api, s.pool, p.matchId ?? '')),
    );
    a.applicationId = appA;
    b.applicationId = appB;
    expect(appA).not.toBe(appB);
  });

  it("4. each sees only their own records; the other's ids are 404", async () => {
    const A = need(a);
    const B = need(b);
    const aApp = a.applicationId ?? '';
    // Lists hold only the caller's own rows.
    const listA = await A.api.applications.list({ query: {} });
    const listB = await B.api.applications.list({ query: {} });
    expect(listA.items.map((i) => i.id)).toEqual([aApp]);
    expect(listB.items.map((i) => i.id)).toEqual([b.applicationId]);
    const profilesB = await B.api.profiles.list({ query: {} });
    expect(profilesB.items.map((p) => p.id)).toEqual([B.on.profileId]);
    const factsB = (await B.api.experience.get({})).items.flatMap((i) => i.facts.map((f) => f.id));
    expect(
      factsB.some((id) => A.on.factIds.includes(id)),
      "B's bank has none of A's facts",
    ).toBe(false);
    // A's ids, asked for by B: not found, for reads and for writes.
    expect(
      await statusOf(B.api.queue.list({ params: { profileId: A.on.profileId }, query: {} })),
    ).toBe(404);
    expect(await statusOf(B.api.applications.detail({ params: { applicationId: aApp } }))).toBe(
      404,
    );
    expect(await statusOf(B.api.applications.review({ params: { applicationId: aApp } }))).toBe(
      404,
    );
    expect(await statusOf(B.api.files.get({ params: { id: A.on.fileId } }))).toBe(404);
    expect(
      await statusOf(
        B.api.experience.factUpdate({
          params: { factId: A.on.factIds[0] ?? '' },
          body: { verified: false },
        }),
      ),
    ).toBe(404);
    expect(await statusOf(B.api.queue.accept({ params: { matchId: a.matchId ?? '' } }))).toBe(404);
    // Nothing B tried changed A's records.
    const factsA = (await A.api.experience.get({})).items.flatMap((i) => i.facts);
    expect(factsA.every((f) => f.verified)).toBe(true);
    expect((await A.api.applications.detail({ params: { applicationId: aApp } })).id).toBe(aApp);
  });

  it("5. each user's audit trail names only their own records, and B's sessions are only B's", async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const A = need(a);
    const B = need(b);
    const ids = (p: Person, o: Onboarded) => [p.applicationId ?? '', o.fileId, ...o.factIds];
    const rows = await sys.pool.query<{ user_id: string | null; target_id: string | null }>(
      'SELECT user_id, target_id FROM audit_events WHERE user_id = ANY($1::uuid[])',
      [[a.userId, b.userId]],
    );
    for (const p of [a, b])
      expect(
        rows.rows.filter((r) => r.user_id === p.userId).length,
        `${p.first} has an audit trail (sign-in at least)`,
      ).toBeGreaterThan(0);
    // No row in one user's trail names a record of the other's.
    const aIds = new Set(ids(a, A.on));
    const bIds = new Set(ids(b, B.on));
    for (const r of rows.rows) {
      const other = r.user_id === a.userId ? bIds : aIds;
      expect(other.has(r.target_id ?? ''), `audit row ${String(r.target_id)}`).toBe(false);
    }
    const sessionsB = await B.api.auth.sessions_list({});
    const sessionsA = await A.api.auth.sessions_list({});
    const idsA = new Set(sessionsA.items.map((s) => s.id));
    expect(sessionsB.items.length).toBeGreaterThan(0);
    expect(sessionsB.items.some((s) => idsA.has(s.id))).toBe(false);
  });

  it('6. no process left loopback and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3, 'no S3 field or value in any log').toEqual([]);
  });
});
