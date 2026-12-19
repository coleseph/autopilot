/**
 * T-107 durable workflow tests (real Postgres 16 + DBOS):
 * - AC 3: a worker killed mid-step resumes without duplicate side effects.
 * - S1 (TM-DB-06): after a full run, the DBOS system tables hold no S2/S3 values.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CHILD = fileURLToPath(new URL('./__tests__/crash-child.ts', import.meta.url));

function runChild(env: Record<string, string>): {
  proc: ChildProcess;
  done: Promise<{ code: number | null; out: string }>;
} {
  const proc = spawn(process.execPath, ['--import', 'tsx', CHILD], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const done = new Promise<{ code: number | null; out: string }>((resolve) => {
    proc.on('exit', (code) => {
      resolve({ code, out });
    });
  });
  return { proc, done };
}

async function waitFor(check: () => boolean, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-107 durable workflows', () => {
  let tdb: TestDatabase;
  let url: string;
  const user = randomUUID();
  const email = `crash-${randomUUID()}@example.test`;
  const salary = '987654321';
  let appId: string;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      email,
    ]);
    const intent = await tdb.pool.query<{ id: string }>(
      "INSERT INTO question_intents (key, version, label, sensitivity) VALUES ('salary', 1, 'Salary', 'S2') RETURNING id",
    );
    await tdb.pool.query(
      "INSERT INTO answers (user_id, intent_id, value, source) VALUES ($1, $2, $3, 'user')",
      [user, intent.rows[0]?.id, salary],
    );
    const app = await tdb.pool.query<{ id: string }>(
      "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'queued', 'one_tap', 'greenhouse') RETURNING id",
      [user],
    );
    appId = app.rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('a worker killed mid-step resumes without duplicate side effects (AC 3)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'crash-'));
    const signal = join(dir, 'signal');
    const workflowId = `crash-${randomUUID()}`;
    const base = {
      DATABASE_URL: url,
      APP_ID: appId,
      USER_ID: user,
      WORKFLOW_ID: workflowId,
      SIGNAL_FILE: signal,
    };

    const first = runChild({ ...base, START: '1', CRASH: '1' });
    await waitFor(() => existsSync(signal), 60_000);
    first.proc.kill('SIGKILL');
    await first.done;

    const mid = await tdb.pool.query<{ state: string }>(
      'SELECT state FROM applications WHERE id = $1',
      [appId],
    );
    expect(mid.rows[0]?.state).toBe('drafting');

    const second = runChild({ ...base, START: '0', CRASH: '0' });
    const { code, out } = await second.done;
    expect(out).toContain('RESULT done');
    expect(code).toBe(0);

    const events = await tdb.pool.query<{ event: string; n: number }>(
      'SELECT event, count(*)::int AS n FROM application_events WHERE application_id = $1 GROUP BY event ORDER BY event',
      [appId],
    );
    expect(events.rows).toEqual([
      { event: 'draft_ready', n: 1 },
      { event: 'start_draft', n: 1 },
    ]);
    const final = await tdb.pool.query<{ state: string }>(
      'SELECT state FROM applications WHERE id = $1',
      [appId],
    );
    expect(final.rows[0]?.state).toBe('drafted');
    const effects = await tdb.pool.query('SELECT 1 FROM outbox WHERE idempotency_key = $1', [
      `${workflowId}:effect`,
    ]);
    expect(effects.rowCount).toBe(1);
  }, 120_000);

  it('DBOS system tables hold no S2/S3 values after a full run (S1, TM-DB-06)', async () => {
    const tables = await tdb.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'dbos' AND table_type = 'BASE TABLE'",
    );
    expect(tables.rows.length).toBeGreaterThan(0);
    const secrets = [email, salary, `w_${user}`];
    for (const { table_name } of tables.rows) {
      const rows = await tdb.pool.query<{ t: string }>(
        `SELECT t::text AS t FROM dbos."${table_name}" t`,
      );
      for (const { t } of rows.rows) {
        for (const value of secrets) expect(t, `dbos.${table_name}`).not.toContain(value);
      }
    }
    const status = await tdb.pool.query(
      "SELECT 1 FROM dbos.workflow_status WHERE name = 'test.crash_resume'",
    );
    expect(status.rowCount).toBeGreaterThan(0);
  });
});
