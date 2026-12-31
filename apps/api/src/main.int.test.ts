/**
 * T-701 boot test: the API process starts from environment variables alone against real
 * Postgres 16, serves /readyz, provisions a data key with each new account, and a bad
 * environment exits non-zero naming the variable without printing its value.
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EgressBlockedError } from '@autopilot/ats-core/egress';
import { EXIT_CONFIG, main, type RunningApi } from './main';

const secret = (name: string) => `${name}-`.padEnd(40, 'k');

function bootEnv(databaseUrl: string): Record<string, string> {
  return {
    ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '0',
    LOG_LEVEL: 'error',
    DATABASE_URL: databaseUrl,
    DB_POOL_MAX: '2',
    API_ORIGIN: 'http://127.0.0.1:8080',
    AUTH_PROVIDER: 'fake',
    PUBLIC_SIGNUP: 'true',
    AUTH_GRANT_KEY: secret('grant'),
    AUTH_CSRF_KEY: secret('csrf'),
    AUTH_CONTEXT_KEY: secret('context'),
    AUTH_REFRESH_PEPPER: secret('pepper'),
    AUTH_COUNTER_KEY: secret('counter'),
  };
}

describe.skipIf(DATABASE_URL === undefined)('API process boot (T-701)', () => {
  let tdb: TestDatabase;
  let started: RunningApi | null;
  let base: string;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    // The process boots on a login shaped like the deployed API's, not the superuser (T-702).
    started = await main(bootEnv(await tdb.loginUrl('app')));
    const addr = started?.app.server.address();
    if (addr === null || addr === undefined || typeof addr === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${String(addr.port)}`;
  }, 60_000);

  afterAll(async () => {
    await started?.stop(0);
    await tdb.drop();
  });

  it('serves /healthz and /readyz with a live database', async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ok', checks: { db: 'ok' } });
  });

  it('refuses protected routes without a session (real principal resolver)', async () => {
    const res = await fetch(`${base}/v1/profiles`);
    expect(res.status).toBe(401);
  });

  it('provisions the wrapped data key when an account is created', async () => {
    const auth = started?.app.autopilot.auth;
    const id = await auth?.identities.createUser({
      providerUserId: 'user_boot_test',
      email: 'boot@example.test',
    });
    const { rows } = await tdb.pool.query<{ dek: boolean }>(
      'SELECT wrapped_dek IS NOT NULL AS dek FROM users WHERE id = $1',
      [id],
    );
    expect(rows[0]?.dek).toBe(true);
  });

  it('installs the egress guard before composing: employer hosts are refused', async () => {
    expect(started?.egress.active).toBe(true);
    await expect(fetch('https://boards.greenhouse.io/acme/jobs/1')).rejects.toBeInstanceOf(
      EgressBlockedError,
    );
    expect(() => https.request('https://jobs.lever.co/acme')).toThrow(EgressBlockedError);
  });

  it('reads the kill switches from feature_flags, never the in-memory flags (T-510)', async () => {
    if (started === null) throw new Error('not started');
    const { db } = started.app.autopilot;
    const { agents, autoKilled } = started.switches;
    const user = '018f0000-0000-7000-8000-0000000000f1';
    const read = () =>
      db.withUserTx(user, async (tx) => ({
        outreach: await agents.isKilled('outreach', tx as never),
        content: await agents.isKilled('content', tx as never),
        auto: await autoKilled(tx),
      }));
    const flip = (key: string, on: boolean) =>
      tdb.pool.query(
        `INSERT INTO feature_flags (key, default_value) VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
        [key, on ? 'true' : 'false'],
      );
    expect(await read()).toEqual({ outreach: false, content: false, auto: false });
    await flip('agents.kill.outreach', true);
    await flip('auto.kill', true);
    expect(await read()).toEqual({ outreach: true, content: false, auto: true });
    await flip('agents.kill.all', true);
    expect((await read()).content).toBe(true);
    for (const key of ['agents.kill.outreach', 'auto.kill', 'agents.kill.all'])
      await flip(key, false);
    expect(await read()).toEqual({ outreach: false, content: false, auto: false });
    // Outside a transaction the agent switch fails closed.
    expect(await agents.isKilled('outreach')).toBe(true);
  });

  it('answers 503 on /readyz once draining', async () => {
    if (started === null) throw new Error('not started');
    started.app.autopilot.draining = true;
    expect((await fetch(`${base}/readyz`)).status).toBe(503);
    started.app.autopilot.draining = false;
  });
});

describe('API process with a bad environment (T-701 AC 3)', () => {
  it('exits 78 naming the variables and printing no value', () => {
    const marker = 'value-marker-71c2';
    const env = { ...bootEnv(`postgres://u:${marker}@127.0.0.1:1/x`), AUTH_GRANT_KEY: marker };
    delete (env as Record<string, string | undefined>)['API_ORIGIN'];
    const entry = fileURLToPath(new URL('./main.ts', import.meta.url));
    const res = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      env: { PATH: process.env['PATH'] ?? '', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(res.status).toBe(EXIT_CONFIG);
    expect(res.stderr).toContain('API_ORIGIN is required');
    expect(res.stderr).toContain('AUTH_GRANT_KEY is malformed');
    expect(`${res.stdout}${res.stderr}`).not.toContain(marker);
  }, 60_000);
});

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      srv.close(() => {
        resolve(port);
      });
    });
  });
}

describe.skipIf(DATABASE_URL === undefined)('bundled API entry (T-701 AC 1)', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('`node apps/api/dist/migrate.js` migrates an empty database, names what it applied, then is a no-op (T-702)', async () => {
    const built = spawnSync(
      process.execPath,
      ['--import', 'tsx', `${ROOT}tools/build/bundle-app.ts`, 'api'],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );
    expect(built.status).toBe(0);
    const name = `t702_mig_${String(process.pid)}_${String(Date.now())}`;
    await tdb.pool.query(`CREATE DATABASE ${name}`);
    try {
      const run = () =>
        spawnSync(process.execPath, [`${ROOT}apps/api/dist/migrate.js`], {
          env: {
            PATH: process.env['PATH'] ?? '',
            DATABASE_URL: new URL(`/${name}`, DATABASE_URL).href,
          },
          encoding: 'utf8',
          timeout: 120_000,
        });
      const first = run();
      expect(first.status).toBe(0);
      expect(first.stdout).toContain('applied 0000_');
      expect(first.stdout).toMatch(/autopilot-migrate: ok \(\d+ applied\)/u);
      const second = run();
      expect(second.status).toBe(0);
      expect(second.stdout).toContain('autopilot-migrate: ok (0 applied)');
      // A database that cannot be reached stops the task with a non-zero exit and no data in the log.
      const bad = spawnSync(process.execPath, [`${ROOT}apps/api/dist/migrate.js`], {
        env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: 'postgres://u:pw@127.0.0.1:1/x' },
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(bad.status).toBe(1);
      expect(`${bad.stdout}${bad.stderr}`).not.toContain('pw');
    } finally {
      await tdb.pool.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
  }, 240_000);

  it('`node apps/api/dist/main.js` starts from env vars alone and serves /readyz', async () => {
    const built = spawnSync(
      process.execPath,
      ['--import', 'tsx', `${ROOT}tools/build/bundle-app.ts`, 'api'],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );
    expect(built.status).toBe(0);
    const port = await freePort();
    const env = {
      ...bootEnv(await tdb.loginUrl('app')),
      PORT: String(port),
      PATH: process.env['PATH'] ?? '',
    };
    const child = spawn(process.execPath, [`${ROOT}apps/api/dist/main.js`], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    try {
      let status = 0;
      for (let i = 0; i < 100 && status !== 200; i++) {
        await new Promise((r) => setTimeout(r, 200));
        status = await fetch(`http://127.0.0.1:${String(port)}/readyz`)
          .then((r) => r.status)
          .catch(() => 0);
      }
      expect(stderr).toBe('');
      expect(status).toBe(200);
      // Model SDKs reach the bundle only through packages/llm-gateway (CLAUDE.md rule).
      const meta = JSON.parse(readFileSync(`${ROOT}apps/api/dist/meta.json`, 'utf8')) as {
        inputs: Record<string, { imports: { path: string }[] }>;
      };
      const sdk = /node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?@anthropic-ai\//;
      const importers = Object.entries(meta.inputs)
        .filter(([file, i]) => !sdk.test(file) && i.imports.some((x) => sdk.test(x.path)))
        .map(([file]) => file);
      expect(importers.length).toBeGreaterThan(0);
      expect(importers.filter((f) => !f.startsWith('packages/llm-gateway/'))).toEqual([]);
    } finally {
      child.kill('SIGKILL');
    }
  }, 120_000);
});
