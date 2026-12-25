/**
 * T-810 journey 4: export, then deletion. Dana asks for a data export and downloads it; then asks
 * to delete the account, cancels, asks again, and once the grace period is over the deletion
 * engine removes the account and its files. Erin, on the same stack, is untouched.
 *
 * Every user step goes through the API with a real step-up. The harness only plays the clock: it
 * moves the request's `scheduled_for` to now, as seven days passing would (the engine reads the
 * database clock). The export archive is read from the link the API returns, the same bytes a
 * browser would save.
 *
 * Proves: T-210 AC 1 (the export holds the user's own rows and files, and nothing of another user),
 * T-210 AC 2 (cancel inside the grace period, then the deletion removes rows, objects and sessions
 * and leaves a proof), T-803 AC 1 (a deletion request ends the user's other sessions). Mutation
 * recorded in the PR: skipping the object step in the deletion engine fails step 5.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '../../packages/contracts/src/index.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootSystem, haveDatabase, type System } from './harness.js';
import type { Api } from './session.js';
import { onboard, type Onboarded } from './steps/user.js';
import { waitFor } from './wait.js';

const run = describe.runIf(haveDatabase());
const DEV_TOTP_CODE = '123456';

async function stepUp(api: Api): Promise<void> {
  const { challengeId } = await api.auth.step_up_challenge({});
  await api.auth.step_up_verify({ body: { challengeId, code: DEV_TOTP_CODE } });
}

async function statusOf(call: Promise<unknown>): Promise<number> {
  try {
    await call;
  } catch (err) {
    if (err instanceof ApiError) return err.status;
    throw err;
  }
  return 200;
}

/** The status and error code of a refused call, or 200 and '' when it succeeds. */
async function refusalOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (err) {
    if (err instanceof ApiError) return `${String(err.status)} ${err.body.error.code}`;
    throw err;
  }
  return '200';
}

/** Entry names and bytes of a STORE-method zip (the export writer's only method). */
function unzip(buf: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Map<string, Uint8Array>();
  let at = 0;
  while (at + 30 <= buf.length && view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const nameLen = view.getUint16(at + 26, true);
    const extraLen = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(buf.subarray(at + 30, at + 30 + nameLen));
    const start = at + 30 + nameLen + extraLen;
    out.set(name, buf.subarray(start, start + size));
    at = start + size;
  }
  return out;
}

interface Person {
  readonly email: string;
  readonly first: string;
  api?: Api;
  userId?: string;
  on?: Onboarded;
  objectKey?: string | undefined;
}

run('journey 4: export, then deletion (T-810)', () => {
  let sys: System | undefined;
  let otherTab: Api | undefined;
  let requestId: string | undefined;
  const dana: Person = { email: 'dana@autopilot.test', first: 'Dana' };
  const erin: Person = { email: 'erin@autopilot.test', first: 'Erin' };
  const need = (p: Person) => {
    if (sys === undefined || p.api === undefined || p.on === undefined || p.userId === undefined)
      throw new Error('earlier steps did not run');
    return { s: sys, api: p.api, on: p.on, userId: p.userId };
  };
  const objectOf = async (s: System, fileId: string) =>
    (await s.pool.query<{ k: string }>('SELECT object_key AS k FROM files WHERE id = $1', [fileId]))
      .rows[0]?.k;

  beforeAll(async () => {
    sys = await bootSystem();
  }, 420_000);
  afterEach((t) => {
    if (t.task.result?.state === 'fail') sys?.dump();
  });
  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  it('1. two users sign in and onboard; Dana also has a second browser', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const s = sys;
    for (const p of [dana, erin]) {
      p.api = (await s.signInAs(p.email)).api;
      p.userId = (await p.api.auth.me({})).userId;
      p.on = await onboard(p.api, s.pool, { first: p.first });
      p.objectKey = await objectOf(s, p.on.fileId);
    }
    otherTab = (await s.signInAs(dana.email)).api;
    expect((await otherTab.auth.me({})).userId).toBe(dana.userId);
    for (const p of [dana, erin])
      expect(existsSync(join(s.objectDir, 'clean', p.objectKey ?? 'missing'))).toBe(true);
  });

  it('2. Dana exports her data and downloads it: her rows and file, none of Erin', async () => {
    const { s, api, on, userId } = need(dana);
    expect(await statusOf(api.privacy.requestExport({})), 'export needs step-up').toBe(403);
    await stepUp(api);
    const req = await api.privacy.requestExport({});
    expect(req.status).toBe('queued');
    const ready = await waitFor('export ready', {
      pool: s.pool,
      timeoutMs: 120_000,
      probe: async () => {
        const st = (await api.privacy.exportStatus({})).export;
        return { done: st?.status === 'ready', seen: `export ${String(st?.status)}`, value: st };
      },
    });
    expect(ready?.exportId).toBe(req.exportId);
    const link = await api.privacy.downloadExport({ params: { exportId: req.exportId } });
    expect(new URL(link.url).origin).toBe(s.fixtures.origin);
    const res = await fetch(link.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
    const entries = unzip(new Uint8Array(await res.arrayBuffer()));
    expect(entries.has('manifest.json')).toBe(true);
    const all = [...entries.values()].map((b) => new TextDecoder().decode(b)).join('\n');
    expect(all).toContain(userId);
    expect(all).toContain(on.profileId);
    expect(
      [...entries.keys()].some((n) => n.startsWith('files/')),
      'the resume is in the archive',
    ).toBe(true);
    const e = need(erin);
    expect(all).not.toContain(e.userId);
    expect(all).not.toContain(e.on.profileId);
    expect(all).not.toContain('Erin');
    const audit = await s.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_events
        WHERE user_id = $1 AND action = 'export.download' AND target_id = $2`,
      [userId, req.exportId],
    );
    expect(audit.rows[0]?.n).toBe(1);
  });

  it('3. a deletion request ends the other browser; cancelling inside the grace period keeps the account', async () => {
    const { api } = need(dana);
    await stepUp(api);
    const first = await api.privacy.requestDeletion({ body: { confirm: 'DELETE' } });
    expect(first.status).toBe('scheduled');
    expect(Date.parse(first.scheduledFor ?? '') - Date.now()).toBeGreaterThan(6 * 86_400_000);
    expect(await statusOf(otherTab?.auth.me({}) ?? Promise.resolve()), 'other browser').toBe(401);
    // In the grace period her own session reaches only the status, cancel and auth routes.
    expect(await refusalOf(api.profiles.list({ query: {} }))).toBe('403 pending_deletion');
    expect(await refusalOf(api.applications.list({ query: {} }))).toBe('403 pending_deletion');
    expect((await api.privacy.deletionStatus({})).status).toBe('scheduled');
    expect((await api.auth.me({})).userId).toBe(dana.userId);
    await stepUp(api);
    const cancelled = await api.privacy.cancelDeletion({});
    expect(cancelled.status).toBe('cancelled');
    expect((await api.privacy.deletionStatus({})).status).toBe('cancelled');
    expect((await api.auth.me({})).userId).toBe(dana.userId);
    expect(await refusalOf(api.profiles.list({ query: {} })), 'cancelled: back to normal').toBe(
      '200',
    );
  });

  it('4. Dana asks again; once the grace period is over the engine deletes the account', async () => {
    const { s, api, userId } = need(dana);
    await stepUp(api);
    const again = await api.privacy.requestDeletion({ body: { confirm: 'DELETE' } });
    expect(again.status).toBe('scheduled');
    const [request] = (
      await s.pool.query<{ id: string }>(
        `SELECT id FROM deletion_requests WHERE user_id = $1 AND status = 'scheduled'`,
        [userId],
      )
    ).rows;
    requestId = request?.id;
    // Seven days pass.
    await s.pool.query(`UPDATE deletion_requests SET scheduled_for = now()::text WHERE id = $1`, [
      requestId,
    ]);
    await waitFor('deletion completed', {
      pool: s.pool,
      timeoutMs: 120_000,
      probe: async () => {
        const r = await s.pool.query<{ status: string }>(
          'SELECT status FROM deletion_requests WHERE id = $1',
          [requestId],
        );
        const st = r.rows[0]?.status ?? 'none';
        return { done: st === 'completed', seen: `deletion ${st}` };
      },
    });
  });

  it("5. Dana's rows and files are gone, her old session is signed out, and the proof counts the objects", async () => {
    const { s, api, userId } = need(dana);
    const users = await s.pool.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    expect(users.rowCount).toBe(0);
    for (const table of ['profiles', 'files', 'experience_items', 'experience_facts', 'answers'])
      expect(
        (await s.pool.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, [userId])).rowCount,
        table,
      ).toBe(0);
    expect(existsSync(join(s.objectDir, 'clean', 'users', userId)), 'clean objects').toBe(false);
    expect(existsSync(join(s.objectDir, 'clean', 'exports', userId)), 'export archive').toBe(false);
    // Her old browser session outlived the account: the principal step finds no user row, so it
    // is a 401 and the provider session is revoked (T-810 auth fix).
    expect(await refusalOf(api.auth.me({}))).toBe('401 unauthenticated');
    expect(await refusalOf(api.profiles.list({ query: {} }))).toBe('401 unauthenticated');
    const proof = await s.pool.query<{ proof: { objectsDeleted?: number } | null }>(
      'SELECT proof FROM deletion_requests WHERE id = $1',
      [requestId],
    );
    // The resume upload, its clean copy and the export archive.
    expect(proof.rows[0]?.proof?.objectsDeleted ?? 0).toBeGreaterThanOrEqual(2);
  });

  it('6. Erin is untouched', async () => {
    const { s, api, on, userId } = need(erin);
    expect((await api.auth.me({})).userId).toBe(userId);
    const profiles = await api.profiles.list({ query: {} });
    expect(profiles.items.map((p) => p.id)).toEqual([on.profileId]);
    const facts = (await api.experience.get({})).items.flatMap((i) => i.facts.map((f) => f.id));
    expect([...facts].sort()).toEqual([...on.factIds].sort());
    expect((await api.files.get({ params: { id: on.fileId } })).status).toBe('clean');
    expect(existsSync(join(s.objectDir, 'clean', erin.objectKey ?? 'missing'))).toBe(true);
  });

  it('7. no process left loopback and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3, 'no S3 field or value in any log').toEqual([]);
  });
});
