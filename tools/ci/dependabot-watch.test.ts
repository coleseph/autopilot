/** T-893: a failed Dependabot run is reported, and the dated findings keep a reason and an end date. */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));

/** Runs the watcher against a fake `gh` that serves `runs` and logs every other call. */
function watch(runs: object[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'dependabot-watch-'));
  try {
    const log = join(dir, 'gh.log');
    writeFileSync(join(dir, 'runs.json'), JSON.stringify(runs));
    writeFileSync(log, '');
    const gh = join(dir, 'gh');
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
if [ "$1" = api ]; then cat "${dir}/runs.json"; exit 0; fi
if [ "$1 $2" = "issue list" ]; then exit 0; fi
echo "$*" >> "${log}"
`,
    );
    chmodSync(gh, 0o755);
    execFileSync('bash', [root('tools/ci/dependabot-watch.sh')], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'o/r' },
    });
    return readFileSync(log, 'utf8').split('\n').filter(Boolean);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const run = (name: string, conclusion: string | null, day: number): object => ({
  name,
  conclusion,
  created_at: `2026-12-${String(day)}T00:00:00Z`,
});

describe('the Dependabot watcher', () => {
  it('T-893 AC 4: opens an issue when the latest finished run of an ecosystem failed', () => {
    const calls = watch([
      run('npm_and_yarn in /. - Update #1', 'success', 10),
      run('npm_and_yarn in /. - Update #2', 'failure', 20),
      run('npm_and_yarn in /. - Update #3', null, 25),
      run('github_actions in /. - Update #4', 'success', 20),
      run('ci', 'failure', 26),
    ]);
    const created = calls.filter((c) => c.startsWith('issue create'));
    expect(created).toHaveLength(1);
    expect(created[0]).toContain('Scheduled run failed: Dependabot npm_and_yarn');
  });

  it('T-893 AC 4: opens nothing when the latest runs passed', () => {
    const calls = watch([
      run('npm_and_yarn in /. - Update #1', 'failure', 10),
      run('npm_and_yarn in /. - Update #2', 'success', 20),
    ]);
    expect(calls.filter((c) => c.startsWith('issue'))).toEqual([]);
  });
});

describe('the dated dependency findings', () => {
  const read = (p: string): string => readFileSync(root(p), 'utf8');

  it('T-893 AC 3: node-forge is at a fixed version', () => {
    const versions = [...read('pnpm-lock.yaml').matchAll(/^ {2}node-forge@(\d+)\.(\d+)\./gmu)];
    expect(versions.length).toBeGreaterThan(0);
    for (const [, major, minor] of versions)
      expect(Number(major) > 1 || Number(minor) >= 5).toBe(true);
  });

  it('T-893 AC 3: each domutils exception has a reason and an end date', () => {
    const toml = read('osv-scanner.toml');
    for (const id of ['GHSA-42h4-gpjh-8xhf', 'GHSA-67qx-9g9r-35qr'])
      expect(toml).toMatch(
        new RegExp(`id = "${id}"\\nignoreUntil = \\d{4}-\\d{2}-\\d{2}\\nreason = "[^"]{40,}"`, 'u'),
      );
  });

  it('T-893 AC 3: the phone app never loads the part of react-native-svg that uses domutils', () => {
    const sources = (dir: string): string[] =>
      readdirSync(root(dir), { withFileTypes: true }).flatMap((e) =>
        e.name === 'node_modules'
          ? []
          : e.isDirectory()
            ? sources(`${dir}/${e.name}`)
            : /\.[cm]?[jt]sx?$/u.test(e.name)
              ? [`${dir}/${e.name}`]
              : [],
      );
    for (const file of sources('apps/mobile'))
      expect(read(file), file).not.toMatch(/react-native-svg\/css|\bLocalSvg\b|\bSvgCss/u);
  });
});
