/**
 * T-701 part 1b boot test: the bundled worker entry starts each role from environment variables
 * alone against real Postgres 16 and DBOS, serves /readyz, drains on SIGTERM and exits 0. A bad
 * environment exits 78 naming the variable without printing its value.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { EXIT_CONFIG } from '@autopilot/config';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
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

const status = (port: number, path: string) =>
  fetch(`http://127.0.0.1:${String(port)}${path}`)
    .then((r) => r.status)
    .catch(() => 0);

async function waitFor(port: number, path: string, want: number): Promise<number> {
  let got = 0;
  for (let i = 0; i < 150 && got !== want; i++) {
    await new Promise((r) => setTimeout(r, 200));
    got = await status(port, path);
  }
  return got;
}

const exited = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => {
    if (child.exitCode !== null) resolve(child.exitCode);
    else
      child.once('exit', (code) => {
        resolve(code);
      });
  });

interface LogLine {
  msg: string;
  component?: string;
  count?: number;
  level: string;
}

describe.skipIf(DATABASE_URL === undefined)('bundled worker entry (T-701 AC 1)', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    const built = spawnSync(
      process.execPath,
      ['--import', 'tsx', `${ROOT}tools/build/bundle-app.ts`, 'workers'],
      { cwd: ROOT, encoding: 'utf8', timeout: 180_000 },
    );
    expect(built.status, built.stderr).toBe(0);
  }, 200_000);
  afterAll(async () => {
    await tdb.drop();
  });

  // CO-18: the gmail role boots only with the Gmail settings; no connection exists, so it calls nobody.
  const GMAIL: Record<string, string> = {
    GOOGLE_OAUTH_CLIENT_ID: 'client-0123456789',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-'.padEnd(40, 'k'),
    GMAIL_REDIRECT_URI: 'https://api.example.test/v1/inbox/gmail/callback',
    GMAIL_PUSH_TOPIC: 'projects/autopilot-test/topics/gmail',
  };
  it.each([
    ['general', 30, {}], // + employer_stage.changed (T-969), + notify.employer_unverified (T-969), + notify.event_reminder (T-837), + notify.visibility_ending (T-975), + notify.new_matches (T-963), + workflow.intro_answer (T-846), + workflow.experience_note_read and _purge (T-741), + send_route.closed and notify.send_route_paused (T-959), + send_approval.withdrawn (T-955), + workflow.resume_import_purge (T-203), + workflow.draft (T-704), + application.approved and notify.ready_on_computer (T-732), + notify.new_sign_in and its summary (T-510), + notify.new_phone (T-901)
    ['privacy', 3, {}], // + workflow.deliver_in_app (T-969)
    ['gmail', 3, GMAIL], // gmail.sync, gmail.undo, gmail.disconnect (CO-18)
  ] as const)(
    '`node apps/workers/dist/main.js` runs the %s role, serves /readyz and stops on SIGTERM',
    async (role, topics, extra: Readonly<Record<string, string>>) => {
      const port = await freePort();
      const child = spawn(process.execPath, [`${ROOT}apps/workers/dist/main.js`], {
        env: {
          PATH: process.env['PATH'] ?? '',
          ENV: 'test',
          WORKER_ROLE: role,
          DATABASE_URL: new URL(`/${tdb.name}`, DATABASE_URL).href,
          DB_POOL_MAX: '2',
          HEALTH_PORT: String(port),
          LOG_LEVEL: 'info',
          ...extra,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      try {
        expect(await waitFor(port, '/readyz', 200), stderr).toBe(200);
        expect(await status(port, '/healthz')).toBe(200);
        expect(await status(port, '/other')).toBe(404);
        child.kill('SIGTERM');
        expect(await exited(child)).toBe(0);
        expect(await status(port, '/readyz')).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      const lines = stdout
        .split('\n')
        .filter((l) => l.startsWith('{'))
        .map((l) => JSON.parse(l) as LogLine);
      const started = lines.find((l) => l.msg === 'workers started');
      expect(started?.component).toBe(`role:${role}`);
      expect(started?.count).toBe(topics);
      expect(lines.filter((l) => l.level === 'error')).toEqual([]);
      expect(stderr).toBe('');
    },
    60_000,
  );

  it('bundles a model SDK only through packages/llm-gateway', () => {
    const meta = JSON.parse(readFileSync(`${ROOT}apps/workers/dist/meta.json`, 'utf8')) as {
      inputs: Record<string, { imports: { path: string }[] }>;
    };
    const sdk = /node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?@anthropic-ai\//;
    const importers = Object.entries(meta.inputs)
      .filter(([file, i]) => !sdk.test(file) && i.imports.some((x) => sdk.test(x.path)))
      .map(([file]) => file);
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((f) => !f.startsWith('packages/llm-gateway/'))).toEqual([]);
  });
});

describe('worker entry with a bad environment (T-701 AC 3)', () => {
  it('exits 78 naming the variables and printing no value', () => {
    const marker = 'value-marker-93ab';
    const entry = fileURLToPath(new URL('./main.ts', import.meta.url));
    const res = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      env: {
        PATH: process.env['PATH'] ?? '',
        ENV: 'staging',
        AUTOPILOT_ENV: 'staging',
        WORKER_ROLE: 'general',
        DATABASE_URL: `postgres://u:${marker}@127.0.0.1:1/x`,
        CONTACT_KEYS: marker,
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(res.status).toBe(EXIT_CONFIG);
    expect(res.stderr).toContain('CONTACT_KEYS is malformed');
    expect(`${res.stdout}${res.stderr}`).not.toContain(marker);
  }, 60_000);

  it('exits 78 naming what the role needs outside dev and test', () => {
    const entry = fileURLToPath(new URL('./main.ts', import.meta.url));
    const res = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      env: {
        PATH: process.env['PATH'] ?? '',
        ENV: 'staging',
        AUTOPILOT_ENV: 'staging',
        WORKER_ROLE: 'privacy',
        DATABASE_URL: 'postgres://u@127.0.0.1:1/x',
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(res.status).toBe(EXIT_CONFIG);
    for (const k of ['KMS_DATA_KEY_ID', 'DELETION_LEDGER_BUCKET', 'BREAKGLASS_REVIEW_FUNCTION'])
      expect(res.stderr).toContain(`${k} is required outside dev and test`);
  }, 60_000);

  it('exits 78 when WORKER_ROLE is missing', () => {
    const entry = fileURLToPath(new URL('./main.ts', import.meta.url));
    const res = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: 'postgres://u@127.0.0.1:1/x' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(res.status).toBe(EXIT_CONFIG);
    expect(res.stderr).toContain('WORKER_ROLE is required');
  }, 60_000);
});
