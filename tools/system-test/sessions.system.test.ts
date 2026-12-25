/**
 * T-810 journey 5: sign out everywhere, and an expired session. One user signs in from three
 * browsers; "sign out of other sessions" (a step-up action) ends the other two at once, on the API
 * and on the web app, and leaves the current one; signing out ends that too. Then a session that
 * has been idle past SESSION_IDLE_S, and one older than SESSION_ABSOLUTE_S, are refused and
 * audited, and the web app sends that browser to sign-in. The user can still sign in afresh.
 *
 * The aged sessions are made the way the clock would make them: the session context cookie the API
 * itself issued, with its `seen` or `ca` time moved back and signed with the run's context key.
 *
 * Proves: T-103 AC 3 (idle and absolute limits), T-103 AC 5 (revoke other sessions), T-510 CO-8
 * (the expiries are audited), ASVS V7.3.1, V7.3.2, V7.4.1, V7.4.2. Mutation recorded in the PR:
 * removing the idle check in apps/api/src/auth/web-session.ts makes step 4 fail.
 */
import { signPayload, verifyPayload } from '../../apps/api/src/auth/cookies.js';
import type { WebContext } from '../../apps/api/src/auth/web-session.js';
import {
  ApiError,
  SESSION_ABSOLUTE_S,
  SESSION_IDLE_S,
} from '../../packages/contracts/src/index.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cookieHeader } from '../dev/dev-stack.js';
import { bootSystem, haveDatabase, type System } from './harness.js';
import { WEB, type Api } from './session.js';

const run = describe.runIf(haveDatabase());

const EMAIL = 'casey@autopilot.test';
const CONTEXT_COOKIE = '__Host-ap_ctx';
/** FakeProvider.validTotpCode, which the dev sign-in's factor accepts. */
const DEV_TOTP_CODE = '123456';

interface Browser {
  readonly api: Api;
  readonly jar: Map<string, string>;
}

async function signedIn(b: Browser): Promise<boolean> {
  try {
    await b.api.auth.me({});
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return false;
    throw err;
  }
}

/** Where the web app sends this browser when it opens Today. */
async function webLanding(b: Browser): Promise<string> {
  const res = await fetch(`${WEB}/`, {
    headers: { cookie: cookieHeader(b.jar) },
    redirect: 'manual',
  });
  if (res.status === 200) return '/';
  return new URL(res.headers.get('location') ?? '/', WEB).pathname;
}

run('journey 5: sign out everywhere, and an expired session (T-810)', () => {
  let sys: System | undefined;
  let userId = '';
  const browsers: Browser[] = [];

  beforeAll(async () => {
    sys = await bootSystem();
  }, 420_000);
  afterEach((t) => {
    if (t.task.result?.state === 'fail') sys?.dump();
  });
  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  const audits = async (action: string): Promise<number> => {
    if (sys === undefined) throw new Error('setup did not run');
    const r = await sys.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = $2',
      [userId, action],
    );
    return r.rows[0]?.n ?? 0;
  };

  /** Re-signs this browser's context cookie with `change` applied, as time passing would. */
  const age = (b: Browser, change: (ctx: WebContext) => WebContext) => {
    if (sys === undefined) throw new Error('setup did not run');
    const key = sys.stack.secrets.AUTH_CONTEXT_KEY;
    const ctx = verifyPayload<WebContext>(key, b.jar.get(CONTEXT_COOKIE));
    if (ctx === null) throw new Error('the API issued no verifiable context cookie');
    b.jar.set(CONTEXT_COOKIE, signPayload(key, change(ctx)));
  };

  it('1. one user signs in from three browsers and sees three sessions', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    for (let i = 0; i < 3; i++) browsers.push(await sys.signInAs(EMAIL));
    const [first] = browsers;
    if (first === undefined) throw new Error('no browser');
    userId = (await first.api.auth.me({})).userId;
    for (const b of browsers) expect((await b.api.auth.me({})).userId).toBe(userId);
    const list = await first.api.auth.sessions_list({});
    expect(list.items).toHaveLength(3);
    expect(list.items.filter((s) => s.current)).toHaveLength(1);
  });

  it('2. "sign out of other sessions" needs a step-up, then ends the other two at once', async () => {
    const [first, second, third] = browsers;
    if (first === undefined || second === undefined || third === undefined)
      throw new Error('earlier steps did not run');
    const refused = await first.api.auth.sessions_revoke_others({}).then(
      () => 0,
      (err: unknown) => (err instanceof ApiError ? err.status : -1),
    );
    expect(refused, 'without a fresh step-up the API refuses').toBe(403);
    const { challengeId } = await first.api.auth.step_up_challenge({});
    await first.api.auth.step_up_verify({ body: { challengeId, code: DEV_TOTP_CODE } });
    const out = await first.api.auth.sessions_revoke_others({});
    expect(out.revoked).toBe(2);
    expect(await signedIn(second)).toBe(false);
    expect(await signedIn(third)).toBe(false);
    expect(await signedIn(first), 'the current session stays').toBe(true);
    expect(await webLanding(second), 'the web app sends a revoked browser to sign-in').toBe(
      '/login',
    );
    expect(await webLanding(first)).toBe('/');
    expect((await first.api.auth.sessions_list({})).items).toHaveLength(1);
    expect(await audits('auth.session.revoke')).toBeGreaterThanOrEqual(1);
  });

  it('3. signing out ends the last session', async () => {
    const [first] = browsers;
    if (first === undefined) throw new Error('earlier steps did not run');
    await first.api.auth.sign_out({});
    expect(await signedIn(first)).toBe(false);
    expect(await webLanding(first)).toBe('/login');
  });

  it('4. a session idle past the limit is refused and audited', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const idle = await sys.signInAs(EMAIL);
    expect(await signedIn(idle)).toBe(true);
    const before = await audits('auth.session.expired_idle');
    age(idle, (c) => ({ ...c, seen: Math.floor(Date.now() / 1000) - SESSION_IDLE_S - 60 }));
    expect(await signedIn(idle)).toBe(false);
    expect(await audits('auth.session.expired_idle')).toBe(before + 1);
    expect(await webLanding(idle)).toBe('/login');
  });

  it('5. a session older than the absolute limit is refused and audited, even when active', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const old = await sys.signInAs(EMAIL);
    const before = await audits('auth.session.expired_absolute');
    const now = Math.floor(Date.now() / 1000);
    age(old, (c) => ({ ...c, seen: now, ca: now - SESSION_ABSOLUTE_S - 60 }));
    expect(await signedIn(old)).toBe(false);
    expect(await audits('auth.session.expired_absolute')).toBe(before + 1);
  });

  it('6. the user signs in afresh and carries on', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const fresh = await sys.signInAs(EMAIL);
    expect((await fresh.api.auth.me({})).userId).toBe(userId);
    expect(await webLanding(fresh)).toBe('/');
  });

  it('7. no process left loopback and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing).toEqual([]);
    expect(egress.refused).toEqual({});
    expect(s3).toEqual([]);
  });
});
