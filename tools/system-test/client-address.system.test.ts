/**
 * T-802 part 4: two visitors through the real web and API (design section 6, AC 1, 2 and 6).
 * The web reads the visitor from X-Forwarded-For the way it does behind the load balancer (the
 * harness sets the header as the ALB would), signs it, and the API limits and audits per visitor
 * instead of per web task. Run with `pnpm test:system` against a Postgres in DATABASE_URL.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDevObjectDir } from '../../packages/files/src/index.js';
import { startSystemFixtures, type SystemFixtures } from '../../fixtures/system/src/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrate } from '../../apps/api/src/migrate-main.js';
import { createTestDatabase, type TestDatabase } from '../../packages/db/src/__tests__/db.js';
import { signInThroughWeb } from '../dev/dev-stack.js';
import { WEB } from './session.js';
import { startSystemStack, type SystemStack } from './stack.js';

const BASE = process.env['DATABASE_URL'];
if (BASE === undefined && process.env['CI'] === 'true')
  throw new Error('DATABASE_URL is unset in CI: the client-address system test would be skipped');
const run = describe.runIf(BASE !== undefined);

/** The first hop of sign-in: the API answers 303 to the provider, or the web sends the visitor to /login. */
async function signInStart(address: string): Promise<'started' | 'refused'> {
  const res = await fetch(`${WEB}/auth/login`, {
    headers: { 'x-forwarded-for': address },
    redirect: 'manual',
  });
  const next = res.headers.get('location') ?? '';
  return res.status === 303 && !next.includes('/login') ? 'started' : 'refused';
}

run('client address through the web (T-802)', () => {
  let stack: SystemStack | undefined;
  let fixtures: SystemFixtures | undefined;
  let tdb: TestDatabase | undefined;
  let objectDir: string | undefined;

  beforeAll(async () => {
    tdb = await createTestDatabase({ migrate: false });
    const url = new URL(BASE ?? '');
    url.pathname = `/${tdb.name}`;
    const databaseUrl = url.href;
    const migrated: string[] = [];
    const code = await runMigrate({ DATABASE_URL: databaseUrl }, (l) => migrated.push(l));
    if (code !== 0) throw new Error(`migrate failed: ${migrated.join('; ')}`);
    objectDir = mkdtempSync(join(tmpdir(), 'system-objects-'));
    fixtures = await startSystemFixtures({
      objectDir: await openDevObjectDir(objectDir, 'http://127.0.0.1:0'),
    });
    // Sign-in needs the API and the web only; no worker consumes anything here.
    stack = await startSystemStack({
      databaseUrl,
      logins: { api: await tdb.loginUrl('app') },
      fixtureOrigin: fixtures.origin,
      objectDir,
      skip: ['general', 'privacy', 'gmail'],
    });
  }, 420_000);

  afterAll(async () => {
    await stack?.stop();
    await fixtures?.close();
    await tdb?.drop();
    if (objectDir !== undefined) rmSync(objectDir, { recursive: true, force: true });
  }, 60_000);

  it('AC 1 and 6: each visitor is audited under their own address, the same visitor under the same hash', async () => {
    const db = tdb?.pool;
    if (db === undefined) throw new Error('setup did not run');
    await signInThroughWeb(WEB, { 'x-forwarded-for': '10.0.1.1' });
    await signInThroughWeb(WEB, { 'x-forwarded-for': '10.0.2.1' });
    await signInThroughWeb(WEB, { 'x-forwarded-for': '10.0.1.1' });
    const { rows } = await db.query<{ ip_hash: string | null }>(
      `SELECT encode(ip_hash, 'hex') AS ip_hash FROM audit_events
        WHERE action = 'auth.sign_in.success' ORDER BY created_at, id`,
    );
    const [a1, b, a2] = rows.map((r) => r.ip_hash);
    expect(rows).toHaveLength(3);
    expect(a1, 'a visitor address is recorded').toBeTruthy();
    expect(b).toBeTruthy();
    expect(a1, 'two /24 prefixes, two hashes (one web task address before)').not.toBe(b);
    expect(a2, 'the same address, the same hash').toBe(a1);
    // Addresses in one /24 share the audit prefix, and the prefix is what is hashed.
    await signInThroughWeb(WEB, { 'x-forwarded-for': '10.0.1.9' });
    const after = await db.query<{ ip_hash: string | null }>(
      `SELECT encode(ip_hash, 'hex') AS ip_hash FROM audit_events
        WHERE action = 'auth.sign_in.success' ORDER BY created_at DESC, id DESC LIMIT 1`,
    );
    expect(after.rows[0]?.ip_hash).toBe(a1);
  });

  it('AC 2: twenty visitors each start sign-in, and the eleventh start from one visitor is limited', async () => {
    for (let i = 1; i <= 20; i++)
      expect(await signInStart(`10.1.0.${String(i)}`), `visitor ${String(i)}`).toBe('started');
    const outcomes: string[] = [];
    for (let i = 0; i < 11; i++) outcomes.push(await signInStart('10.2.0.1'));
    expect(outcomes.slice(0, 10)).toEqual(Array<string>(10).fill('started'));
    expect(outcomes[10], 'the eleventh from one address').toBe('refused');
    // Another visitor is not affected by the limited one.
    expect(await signInStart('10.2.0.2')).toBe('started');
  });
});
