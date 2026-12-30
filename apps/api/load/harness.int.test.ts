/** The nightly load harness at a tiny size, so a change that breaks it fails its own pull request. */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { DATABASE_URL } from '@autopilot/db/testing';

const run = promisify(execFile);
const api = fileURLToPath(new URL('..', import.meta.url));

describe.skipIf(DATABASE_URL === undefined)('load harness', () => {
  it('T-880: starts, measures every route, drains the outbox and finishes', async () => {
    // Budgets are the nightly run's job: a slow runner must not fail a pull request here.
    const { stdout } = await run('pnpm', ['exec', 'tsx', 'load/harness.ts'], {
      cwd: api,
      env: {
        ...process.env,
        LOAD_JOBS: '200',
        LOAD_USERS: '3',
        LOAD_ACTIVE: '2',
        LOAD_OUTBOX: '100',
        DURATION_S: '1',
        LOAD_JUDGE: 'off',
      },
      maxBuffer: 20 * 1024 * 1024,
    });
    expect(stdout).toMatch(/Outbox claim: [1-9]\d* rows/);
  }, 120_000);
});
