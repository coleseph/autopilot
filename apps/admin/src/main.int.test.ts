/**
 * T-701 part 1c boot test: the admin process starts from environment variables alone against real
 * Postgres 16, serves /readyz, and stops gracefully. A bad environment exits 78 naming the variable
 * without printing its value.
 */
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXIT_CONFIG } from '@autopilot/config';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main, type RunningAdmin } from './main.js';

const env = (databaseUrl: string): Record<string, string> => ({
  ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '0',
  ADMIN_ORIGIN: 'http://localhost:8082',
  STAFF_EMAIL_DOMAIN: 'corp.test',
  WORKOS_STAFF_ORG_ID: 'org_staff',
  WORKOS_CLIENT_ID: 'client_admin',
  WORKOS_API_KEY: 'sk_example_admin',
  SESSION_SECRET: randomBytes(32).toString('base64'),
  DATABASE_URL: databaseUrl,
});

/** The FIDO metadata stand-in: the real service downloads the signed MDS3 BLOB. */
const fido = { initialize: () => Promise.resolve() };

describe.skipIf(DATABASE_URL === undefined)('admin process boot (T-701 AC 1)', () => {
  let tdb: TestDatabase;
  let running: RunningAdmin | null;
  let base: string;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    running = await main(env(new URL(`/${tdb.name}`, DATABASE_URL).href), { fido });
    const addr = running?.app.server.address();
    if (addr === null || addr === undefined || typeof addr === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${String(addr.port)}`;
  }, 60_000);

  afterAll(async () => {
    await running?.stop(0);
    await tdb.drop();
  });

  it('serves /healthz and /readyz with a live database, behind the egress guard', async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ok' });
    expect(running?.egress.active).toBe(true);
  });

  it('keeps the break-glass pages off without a broker', async () => {
    expect((await fetch(`${base}/breakglass`)).status).toBe(404);
  });

  it('stops: readyz goes away and a second stop is a no-op', async () => {
    const code = await running?.stop(5_000);
    expect(code).toBe(0);
    expect(await running?.stop()).toBe(0);
    expect(
      await fetch(`${base}/readyz`)
        .then((r) => r.status)
        .catch(() => 0),
    ).toBe(0);
  });
});

describe('admin process with a bad environment (T-701 AC 3)', () => {
  it('exits 78 naming the variables and printing no value', () => {
    const marker = 'value-marker-2e9f';
    const entry = fileURLToPath(new URL('./main.ts', import.meta.url));
    const bad = { ...env(`postgres://u:${marker}@127.0.0.1:1/x`), SESSION_SECRET: marker };
    delete (bad as Record<string, string | undefined>)['WORKOS_API_KEY'];
    const res = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      env: { PATH: process.env['PATH'] ?? '', ...bad },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(res.status).toBe(EXIT_CONFIG);
    expect(res.stderr).toContain('WORKOS_API_KEY is required');
    expect(res.stderr).toContain('SESSION_SECRET is malformed');
    expect(`${res.stdout}${res.stderr}`).not.toContain(marker);
  }, 60_000);
});
