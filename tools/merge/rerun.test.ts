/** T-887: when the queue runs a failed test lock again. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rerunFailed } from './github.ts';

/** Says that the job ran `ATTEMPT` times and failed, the last time from 23:11 to 23:12. */
const GH = `#!/usr/bin/env node
const url = process.argv[3];
const run = {
  id: 7,
  name: 'test-lock',
  status: 'completed',
  conclusion: 'failure',
  started_at: '2027-01-01T23:11:00Z',
  completed_at: '2027-01-01T23:12:00Z',
  app: { slug: 'github-actions' },
  details_url: 'https://github.com/o/r/actions/runs/5/job/7',
};
if (url.includes('/check-runs')) console.log(JSON.stringify({ check_runs: [run] }));
else if (url.endsWith('/rerun-failed-jobs')) console.log('{}');
else console.log(JSON.stringify({ run_attempt: Number(process.env.ATTEMPT) }));
`;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rerun-'));
  writeFileSync(join(dir, 'gh'), GH, { mode: 0o755 });
  vi.stubEnv('PATH', `${dir}:${process.env['PATH'] ?? ''}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const after = (attempts: number, approvedAt?: string): boolean => {
  vi.stubEnv('ATTEMPT', String(attempts));
  return rerunFailed('abc', 'test-lock', approvedAt);
};

it('T-887: runs a failed job again at most three times', () => {
  expect(after(3)).toBe(true);
  expect(after(4)).toBe(false);
});

it('T-887: an approval that the last run did not read always gets another run', () => {
  expect(after(4, '2027-01-01T23:16:00Z')).toBe(true);
  // Written while the job ran, which may have read the reviews before that.
  expect(after(9, '2027-01-01T23:11:30Z')).toBe(true);
  expect(after(4, '2027-01-01T15:15:00Z')).toBe(false);
});
