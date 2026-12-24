/**
 * T-809: a CI step must not hide a failure. These forms turn a failed command into a green step, so
 * each use in a workflow or an action has to be on the list below with the reason it is safe.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const github = readdirSync(join(root, '.github'), { recursive: true, encoding: 'utf8' })
  .filter((f) => /^(workflows|actions)\/.*\.ya?ml$/u.test(f))
  .map((f) => `.github/${f}`);

const FORMS: readonly RegExp[] = [
  /\|\|\s*(true|:|echo\b|exit 0)/u,
  /continue-on-error:\s*(?!false)/u,
  /\bset \+(e|o pipefail)/u,
  /\bif git diff\b[^\n]*\|/u,
];
const ALLOWED: Readonly<Record<string, string>> = {
  '.github/workflows/nightly-flake.yml: --reporter=default --reporter=json --outputFile.json=flake/vitest.json || true':
    'a failing test is the finding here; report.ts fails the night when a run left no report',
  '.github/workflows/nightly-flake.yml: cat flake/issue.md >> "$GITHUB_STEP_SUMMARY" || true':
    'only copies the text to the summary page; the status was taken before it and fails the job',
};

export const swallows = (line: string): boolean =>
  !/^\s*#/u.test(line) && FORMS.some((re) => re.test(line));

describe('workflow steps report their failures', () => {
  it('uses no form that hides a failure', () => {
    expect(github.length).toBeGreaterThan(5);
    const found = github.flatMap((f) =>
      readFileSync(join(root, f), 'utf8')
        .split('\n')
        .filter((l) => swallows(l) && ALLOWED[`${f}: ${l.trim()}`] === undefined)
        .map((l) => `${f}: ${l.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it('knows the forms', () => {
    for (const bad of [
      'osv-scanner scan --output r.json || true',
      'cmd || :',
      'cmd || echo "failed"',
      'continue-on-error: true',
      'set +e',
      'if git diff --name-only "$B" HEAD | grep -q x; then',
    ])
      expect(swallows(bad)).toBe(true);
    for (const fine of ['cmd || exit 1', 'cmd || status=$?', '# never use || true', 'pnpm test'])
      expect(swallows(fine)).toBe(false);
  });
});

describe('osv-scan.sh', () => {
  const run = (code: number, report: string): number | null => {
    const dir = mkdtempSync(join(tmpdir(), 'osv-'));
    try {
      writeFileSync(
        join(dir, 'osv-scanner'),
        `#!/bin/sh\nfor a; do out="$a"; done\nprintf '%s' '${report}' > "$out"\nexit ${code}\n`,
      );
      chmodSync(join(dir, 'osv-scanner'), 0o755);
      return spawnSync('bash', [join(root, 'tools/ci/osv-scan.sh'), join(dir, 'r.json')], {
        env: { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}` },
        stdio: 'ignore',
      }).status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it('passes findings on to the SLA check and fails when the scan itself failed', () => {
    expect(run(0, '{}')).toBe(0);
    expect(run(1, '{}')).toBe(0);
    expect(run(127, '{}')).toBe(127);
    expect(run(128, '{}')).toBe(128);
    expect(run(0, '')).toBe(1);
  });
});
