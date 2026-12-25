/**
 * T-810 journey 2: an ordinary browsing session, and sign-in limits per visitor address.
 *
 * A signed-in person loads 30 pages and takes 10 actions inside a minute and stays signed in; every
 * page render asks the API who is signed in, which was in the 10-a-minute `auth` class until T-801
 * moved `auth.me` to its own `session` class (audit 2 F-26). Then two visitors start sign-in from
 * two addresses: the web signs each visitor's address for the API (T-802, CLIENT_ASSERTION_KEYS),
 * so one address spending its sign-in limit does not touch the other's (F-27: before T-802 every
 * visitor shared the web task's address, one bucket for everybody).
 *
 * Proves: T-801 AC 1 (30 page loads in a minute stay signed in), T-802 AC 2 (per-visitor sign-in
 * limits), T-810 AC 4. Mutations recorded in the PR: `auth.me` back in the `auth` class fails
 * step 2; the web without CLIENT_ASSERTION_KEYS fails step 3.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootSystem, haveDatabase, type System } from './harness.js';
import { clientFor, type Api } from './session.js';
import { landing, signInAt, startSignIn, visitor, webGet, type Visitor } from './steps/browse.js';

const run = describe.runIf(haveDatabase());

/** One key, shared by the web (signs) and the API (verifies), as infra injects it (T-802). */
const ASSERTION_KEYS = `1:${randomBytes(32).toString('base64')}`;
/** The `auth` rate class: sign-in starts per address per minute (apps/api/src/routing/defineRoute.ts). */
const AUTH_LIMIT_PER_MINUTE = 10;
/** Signed-in pages a person moves between; each render asks the API who is signed in. */
const PAGES = ['/', '/applications', '/profiles', '/answers', '/settings', '/jobs'] as const;

run('journey 2: browsing stays signed in; sign-in limits are per address (T-810)', () => {
  let sys: System | undefined;
  let me: Visitor | undefined;
  let api: Api | undefined;

  beforeAll(async () => {
    sys = await bootSystem({
      extraEnv: {
        web: { CLIENT_ASSERTION_KEYS: ASSERTION_KEYS, WEB_TRUST_PROXY_HOPS: '1' },
        api: { CLIENT_ASSERTION_KEYS: ASSERTION_KEYS },
      },
    });
  }, 420_000);
  afterEach((t) => {
    if (t.task.result?.state === 'fail') sys?.dump();
  });
  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  it('1. a person signs in through the web app from their own address', async () => {
    me = visitor('198.51.100.7');
    await signInAt(me);
    api = clientFor(me.jar);
    expect((await api.auth.me({})).userId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('2. 30 page loads and 10 actions inside a minute, and still signed in (T-810 AC 4)', async () => {
    if (me === undefined || api === undefined) throw new Error('step 1 did not run');
    const t0 = Date.now();
    const pages: string[] = [];
    for (let i = 0; i < 30; i++) {
      pages.push(
        `${PAGES[i % PAGES.length] ?? '/'} ${landing(await webGet(me, PAGES[i % PAGES.length] ?? '/'))}`,
      );
      // An action every third page: saving an answer, as the answers page does.
      if (i % 3 === 2)
        await api.answers.put({
          params: { intentKey: 'first_name' },
          body: { value: `Robin${String(i)}` },
        });
    }
    expect(Date.now() - t0, 'inside one rate window').toBeLessThan(60_000);
    expect(
      pages.filter((p) => !p.endsWith(' ok')),
      'every page rendered signed in',
    ).toEqual([]);
    expect((await api.auth.me({})).userId).toMatch(/^[0-9a-f-]{36}$/);
    expect(landing(await webGet(me, '/'))).toBe('ok');
  });

  it('3. one address spends its sign-in limit; another address is not affected (T-810 AC 4)', async () => {
    const busy = visitor('203.0.113.40');
    const starts: string[] = [];
    for (let i = 0; i < AUTH_LIMIT_PER_MINUTE + 1; i++) starts.push(await startSignIn(busy));
    const allowed = starts.filter((s) => s.startsWith('/auth/callback'));
    expect(allowed, 'the limit holds at 10 for this address').toHaveLength(AUTH_LIMIT_PER_MINUTE);
    expect(starts.at(-1), 'the 11th is refused with no detail').toBe('/login?reason=unavailable');
    // Somebody else, elsewhere, signs in at the same moment.
    const other = visitor('192.0.2.77');
    expect(await startSignIn(other)).toMatch(/^\/auth\/callback\?/);
    await signInAt(visitor('192.0.2.78'));
    // And the person from step 1 is still signed in.
    if (me !== undefined) expect(landing(await webGet(me, '/'))).toBe('ok');
  });

  it('4. no process left loopback and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3, 'no S3 field or value in any log').toEqual([]);
  });
});
