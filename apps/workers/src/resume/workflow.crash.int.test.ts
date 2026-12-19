/**
 * T-203 crash resume: a worker killed after the merge committed but before DBOS checkpointed the
 * step recovers without duplicating items, facts or the audit row (section 3.1: every step is
 * idempotent).
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { buildCase } from '@autopilot/evals';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CHILD = fileURLToPath(new URL('./__tests__/crash-child.ts', import.meta.url));

function runChild(env: Record<string, string>) {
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

describe.skipIf(DATABASE_URL === undefined)('T-203 resume import crash resume', () => {
  let tdb: TestDatabase;
  const user = randomUUID();
  let importId = '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'e@x.test',
    ]);
    const file = await tdb.pool.query<{ id: string }>(
      "INSERT INTO files (user_id, purpose, object_key, sha256, scan_status, mime_sniffed) VALUES ($1, 'resume', 'k/1', 'x', 'clean', 'application/pdf') RETURNING id",
      [user],
    );
    const imp = await tdb.pool.query<{ id: string }>(
      'INSERT INTO resume_imports (user_id, file_id) VALUES ($1, $2) RETURNING id',
      [user, file.rows[0]?.id],
    );
    importId = imp.rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('recovers after a kill between merge commit and checkpoint, with no duplicates', async () => {
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    const signal = join(mkdtempSync(join(tmpdir(), 'resume-crash-')), 'signal');
    const base = {
      DATABASE_URL: url,
      IMPORT_ID: importId,
      USER_ID: user,
      WORKFLOW_ID: `resume-crash-${randomUUID()}`,
      SIGNAL_FILE: signal,
    };
    const first = runChild({ ...base, START: '1', CRASH: '1' });
    await waitFor(() => existsSync(signal), 60_000);
    first.proc.kill('SIGKILL');
    await first.done;

    const counts = async () =>
      (
        await tdb.pool.query<{ items: number; facts: number; audits: number }>(
          `SELECT (SELECT count(*)::int FROM experience_items WHERE user_id = $1) AS items,
                  (SELECT count(*)::int FROM experience_facts WHERE user_id = $1) AS facts,
                  (SELECT count(*)::int FROM audit_events WHERE user_id = $1 AND action = 'resume.import') AS audits`,
          [user],
        )
      ).rows[0];
    const afterCrash = await counts();
    const golden = buildCase(3);
    expect(afterCrash?.items).toBe(golden.expected.roles.length);
    expect(afterCrash?.audits).toBe(1);

    const second = runChild({ ...base, START: '0', CRASH: '0' });
    const { code, out } = await second.done;
    expect(out).toContain('RESULT');
    expect(code).toBe(0);
    expect(await counts()).toEqual(afterCrash);
    const row = await tdb.pool.query<{ status: string }>(
      'SELECT status FROM resume_imports WHERE id = $1',
      [importId],
    );
    expect(row.rows[0]?.status).toBe('review');
  }, 120_000);
});
