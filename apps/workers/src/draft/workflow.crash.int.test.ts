/**
 * T-704 AC 2: a worker SIGKILLed inside a step, after its transaction committed but before DBOS
 * checkpointed it, recovers to the same end state with one event per edge and one stored draft.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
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

describe.skipIf(DATABASE_URL === undefined)('T-704 draft workflow crash resume', () => {
  let tdb: TestDatabase;
  const user = randomUUID();
  let fact = '';
  let job = '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'c@x.test',
    ]);
    fact = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO experience_facts (user_id, text) VALUES ($1, 'Shipped the thing.') RETURNING id",
        [user],
      )
    ).rows[0]?.id as string;
    job = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Engineer', $1::jsonb, 'c1') RETURNING id",
        [JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).rows[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it.each(['draft', 'draft_ready', 'prepare'])(
    'killed after %s committed, recovery ends placed with one event per edge and one draft',
    async (crashAt) => {
      const app = (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id",
          [user, job],
        )
      ).rows[0]?.id as string;
      const signal = join(mkdtempSync(join(tmpdir(), 'draft-crash-')), 'signal');
      const base = {
        DATABASE_URL: new URL(`/${tdb.name}`, DATABASE_URL).href,
        APPLICATION_ID: app,
        USER_ID: user,
        FACT_ID: fact,
        WORKFLOW_ID: `draft-crash-${randomUUID()}`,
        SIGNAL_FILE: signal,
      };
      const first = runChild({ ...base, START: '1', CRASH_AT: crashAt });
      await waitFor(() => existsSync(signal), 60_000);
      first.proc.kill('SIGKILL');
      await first.done;

      const second = runChild({ ...base, START: '0', CRASH_AT: '' });
      const { code, out } = await second.done;
      expect(out).toContain('RESULT');
      expect(code).toBe(0);

      const events = await tdb.pool.query<{ event: string }>(
        'SELECT event FROM application_events WHERE application_id = $1 ORDER BY created_at, id',
        [app],
      );
      expect(events.rows.map((e) => e.event)).toEqual([
        'start_draft',
        'draft_ready',
        'route_to_lane',
      ]);
      const drafts = await tdb.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM application_drafts WHERE application_id = $1',
        [app],
      );
      expect(drafts.rows[0]?.n).toBe(1);
      const state = await tdb.pool.query<{ state: string }>(
        'SELECT state FROM applications WHERE id = $1',
        [app],
      );
      // T-956 part 4: this rig's job has no form we can read and the application no profile, so
      // the lane policy v2 places it by hand. The crash recovery itself is what is under test.
      expect(state.rows[0]?.state).toBe('manual_prep');
    },
    120_000,
  );
});
