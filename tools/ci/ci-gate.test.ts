/** T-809 (F-36): the merge gate. `ci-ok` is the single required check, so it must wait for every job. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string): string => readFileSync(root(p), 'utf8');
const ci = read('.github/workflows/ci.yml');
const slow = read('.github/workflows/slow.yml');

const jobNames = (text: string): string[] => {
  const body = text.slice(text.indexOf('\njobs:\n'));
  return [...body.matchAll(/^ {2}([a-z0-9-]+):\s*$/gmu)].map((m) => m[1] as string);
};

const ciOkNeeds = (): string[] => {
  const m = /\n {2}ci-ok:\n[\s\S]*?needs:\s*\[([^\]]+)\]/u.exec(ci);
  expect(m).not.toBeNull();
  return (m?.[1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
};

describe('limits compared with the base (T-809)', () => {
  it('reads them from the main that was merged into the checkout, not from one that moved on', () => {
    expect(ci.match(/--base "HEAD\^1"/gu)).toHaveLength(2);
    expect(ci).toContain('base="HEAD^1"');
    expect(ci).not.toMatch(/origin\/\$\{?BASE_REF/u);
  });
});

describe('ci-ok needs list', () => {
  it('pins the exact set of gate jobs, browser tests, system journey and infra included', () => {
    expect([...ciOkNeeds()].sort()).toEqual(
      [
        'tested',
        'install',
        'typecheck',
        'lint',
        'test-lock',
        'unit',
        'integration',
        'coverage',
        'semgrep',
        'gitleaks',
        'deps',
        'security-docs',
        'workflow-lint',
        'gates-selftest',
        'rls-drift',
        'authz-matrix',
        'slow',
        'compat',
        'mutation',
        'infra',
        'mobile-changes',
        'mobile-test',
      ].sort(),
    );
  });

  it('waits for every other job in ci.yml, so a new job cannot be forgotten', () => {
    const others = jobNames(ci).filter((j) => j !== 'ci-ok' && j !== 'wake-queue');
    expect([...ciOkNeeds()].sort()).toEqual([...others].sort());
  });

  it('runs always and reads the result of every job', () => {
    expect(ci).toMatch(/ci-ok:\n {4}if: \$\{\{ always\(\) \}\}/u);
    expect(ci).toContain('grep -qvx success');
  });

  it('calls the system test as a reusable workflow and no longer triggers it on pull_request', () => {
    expect(slow).toMatch(/\n {2}system:\n {4}uses: \.\/\.github\/workflows\/system\.yml/u);
    const system = read('.github/workflows/system.yml');
    expect(system).toMatch(/\non:\n {2}workflow_call:/u);
    expect(system).not.toMatch(/\n {2}pull_request:/u);
  });

  it('calls mutation testing as a reusable workflow whose gate job passes when no module changed (T-816 AC 3)', () => {
    expect(ci).toMatch(
      /\n {2}mutation:\n(?: {4}(?:needs|if):.*\n)+ {4}uses: \.\/\.github\/workflows\/mutation\.yml/u,
    );
    const mutation = read('.github/workflows/mutation.yml');
    expect(mutation).toMatch(/\non:\n {2}workflow_call:/u);
    expect(mutation).not.toMatch(/\n {2}pull_request:/u);
    const gate = mutation.slice(
      mutation.indexOf('\n  mutation:\n'),
      mutation.indexOf('\n  report:\n'),
    );
    expect(gate).toContain('if: ${{ always() }}');
    // On the merge train: only what the train changes, and no word in the nightly run's issue (T-809).
    expect(mutation).toContain('BASE=$(git merge-base origin/main HEAD)');
    expect(mutation).toContain("if: ${{ always() && github.workflow == 'mutation' }}");
    expect(gate).toContain('test "$SELECT" = success');
    expect(gate).toContain('test "$RESULT" = success || test "$RESULT" = skipped');
    // Each changed module runs as its own matrix job with a 10-minute budget.
    expect(mutation).toContain('run.ts --changed "$BASE" --list');
    expect(mutation).toMatch(/budget 10 minutes\)\n {8}timeout-minutes: 10\n/u);
  });

  it('runs the mutation floor ratchet on PRs, with the override label read live (T-816)', () => {
    const mutation = read('.github/workflows/mutation.yml');
    const select = mutation.slice(
      mutation.indexOf('\n  select:\n'),
      mutation.indexOf('\n  module:\n'),
    );
    expect(select).toContain('pull-requests: read');
    expect(select).toContain("if: ${{ github.event_name == 'pull_request' }}");
    expect(select).toContain("grep -qx 'mutation-floor-override'");
    expect(select).toContain('tools/mutation/run.ts --ratchet "$BASE"');
    const start = ci.indexOf('\n  mutation:\n');
    const end = ci.indexOf('\n  infra:\n', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const caller = ci.slice(start, end);
    expect(caller).toContain('pull-requests: read');
  });

  it('always runs the infra job and skips only its steps when nothing under infra changed', () => {
    expect(existsInfraWorkflow()).toBe(false);
    const infra = ci.slice(ci.indexOf('\n  infra:\n'), ci.indexOf('\n  ci-ok:\n'));
    expect(infra.match(/\n {4}if:.*/gu)).toEqual([
      "\n    if: ${{ !cancelled() && needs.tested.outputs.done != 'true' && needs.tested.outputs.light != 'true' }}",
    ]);
    expect(infra).toContain("steps.changed.outputs.run == 'true'");
    expect(infra).toContain('pnpm --filter @autopilot/infra test');
    expect(infra).toContain('checkov -d cdk.out');
  });
});

describe('infra change filter', () => {
  // Every workspace package infra imports, directly or through another package.
  const closure = (): string[] => {
    const seen = new Set<string>();
    const names = new Map<string, string>();
    for (const d of readdirSync(root('packages'))) {
      const pj = JSON.parse(read(`packages/${d}/package.json`)) as { name: string };
      names.set(pj.name, d);
    }
    const walk = (pkgJson: string): void => {
      const pj = JSON.parse(read(pkgJson)) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const [n, v] of Object.entries({ ...pj.dependencies, ...pj.devDependencies })) {
        const dir = names.get(n);
        if (v.startsWith('workspace:') && dir !== undefined && !seen.has(dir)) {
          seen.add(dir);
          walk(`packages/${dir}/package.json`);
        }
      }
    };
    walk('infra/package.json');
    return [...seen].sort();
  };

  it('re-checks infra when any workspace package it depends on changes', () => {
    const m = /grep -qE '(\^\([^']+\))'/u.exec(ci);
    expect(m).not.toBeNull();
    const filter = new RegExp(m?.[1] ?? '', 'u');
    expect(closure().length).toBeGreaterThan(0);
    for (const dir of closure()) expect(filter.test(`packages/${dir}/src/x.ts`)).toBe(true);
    for (const p of [
      'infra/src/a.ts',
      'pnpm-lock.yaml',
      '.github/workflows/ci.yml',
      '.github/actions/setup/action.yml',
    ]) {
      expect(filter.test(p)).toBe(true);
    }
    expect(filter.test('apps/web/src/a.ts')).toBe(false);
  });
});

describe('slow tests (T-809)', () => {
  it('slow-ok waits for every job of slow.yml', () => {
    const needs =
      /\n {2}slow-ok:\n[\s\S]*?needs:\s*\[([^\]]+)\]/u.exec(slow)?.[1]?.split(',') ?? [];
    expect(needs.map((s) => s.trim()).sort()).toEqual(
      jobNames(slow)
        .filter((j) => j !== 'slow-ok' && j !== 'wake-queue')
        .sort(),
    );
    expect(needs).toHaveLength(5);
    expect(slow).toMatch(/slow-ok:\n {4}if: \$\{\{ always\(\) \}\}/u);
  });

  it('runs the store build dry run (T-939) beside the Android build, under slow-ok', () => {
    const job = slow.slice(slow.indexOf('\n  mobile-release:\n'), slow.indexOf('\n  slow-ok:\n'));
    expect(job).toContain("if: ${{ needs.mobile-changes.outputs.mobile == 'true' }}");
    expect(job).toContain('uses: ./.github/workflows/mobile-build.yml');
    expect(job).toMatch(/with:\n {6}release: false\n {6}ios: false/u);
    expect(slow).toContain('for job in mobile-android mobile-release; do');
  });

  it('ci leaves them out on a pull request only', () => {
    const job = ci.slice(ci.indexOf('\n  slow:\n'), ci.indexOf('\n  infra:\n'));
    expect(job).toContain(
      "if: ${{ !cancelled() && needs.tested.outputs.done != 'true' && needs.tested.outputs.light != 'true' && github.event_name != 'pull_request' }}",
    );
    expect(job).toContain('uses: ./.github/workflows/slow.yml');
  });

  it('leaves the same jobs out of a light run that ci-ok expects to be left out (T-887 AC 4)', () => {
    const kept = JSON.parse(/kept='(\[[^']+\])'/u.exec(ci)?.[1] ?? '[]') as string[];
    expect(kept).toHaveLength(7);
    // These two wait for a job that is left out, so they are too.
    const below = ['coverage', 'mobile-test'];
    for (const name of ciOkNeeds().filter((j) => j !== 'tested' && !below.includes(j))) {
      const job = ci.slice(ci.indexOf(`\n  ${name}:\n`) + 1);
      const looks = /^ {4}if: (.*)$/mu.exec(job)?.[1]?.includes("outputs.light != 'true'");
      expect(looks, name).toBe(!kept.includes(name));
    }
  });

  it('T-887: leaves out for a hand-over only the three jobs that ci-ok lets off', () => {
    const off = JSON.parse(/jq -c '\. - (\[[^\]]+\])'/u.exec(ci)?.[1] ?? '[]') as string[];
    expect(off).toEqual(['install', 'typecheck', 'lint']);
    for (const name of ciOkNeeds().filter((j) => j !== 'tested')) {
      const job = ci.slice(ci.indexOf(`\n  ${name}:\n`) + 1);
      const looks =
        /^ {4}if: (.*)$/mu.exec(job)?.[1]?.includes("outputs.handed != 'true'") === true;
      expect(looks, name).toBe(off.includes(name));
    }
  });

  it('decides with the files and the packages of main on a pull request (T-887 AC 4)', () => {
    const job = ci.slice(ci.indexOf('\n  tested:\n'), ci.indexOf('\n  install:\n'));
    expect(job).toContain('git show "HEAD^1:tools/ci/light.sh" > "$RUNNER_TEMP/light.sh"');
    expect(job).toContain('bash "$RUNNER_TEMP/light.sh" pull "HEAD^1"');
    const [checkout, setup, decide] = [
      ...['git checkout --quiet --detach "$BASE"', 'uses: ./.github/actions/setup'],
      ...['light.sh took-main "$BASE" "$HEAD"'],
    ].map((s) => job.indexOf(s));
    expect(checkout).toBeGreaterThan(0);
    expect(setup).toBeGreaterThan(checkout ?? 0);
    expect(decide).toBeGreaterThan(setup ?? 0);
  });

  it('starts the phone builds from the queue, not on every push (T-887 AC 3)', () => {
    for (const file of ['mobile.yml', 'mobile-ios.yml']) {
      const on = read(`.github/workflows/${file}`).split('\npermissions:')[0] ?? '';
      expect(on).toContain('\n  workflow_dispatch:');
      expect(on).not.toMatch(/- '(apps|packages)\//u);
    }
  });

  it('every job of ci.yml runs unless the train tested these files', () => {
    // One that waits for a skipped job would otherwise be skipped as well.
    const after = ['tested', 'ci-ok', 'wake-queue'];
    for (const name of jobNames(ci).filter((j) => !after.includes(j))) {
      const job = ci.slice(ci.indexOf(`\n  ${name}:\n`) + 1);
      expect(/^ {4}if: (.*)$/mu.exec(job)?.[1], name).toMatch(/^\$\{\{ !cancelled\(\) && /u);
    }
  });
});

describe('waking the merge queue (T-809)', () => {
  const queue = read('.github/workflows/merge-queue.yml');
  const wake = read('.github/workflows/wake-queue.yml');
  const jobOf = (text: string): string => text.slice(text.indexOf('\n  wake-queue:\n'));

  it('runs of a session or the App wake it with their event', () => {
    expect(queue).toContain('workflows: [ci, slow]');
  });

  it('runs that the queue started wake it themselves, passed or failed', () => {
    // GitHub sends no event for what the workflow token started.
    const bot = "github.triggering_actor == 'github-actions[bot]' }}";
    expect(jobOf(ci)).toContain(`needs: ci-ok\n    if: \${{ always() && ${bot}`);
    expect(jobOf(slow)).toContain(
      `needs: slow-ok\n    if: \${{ always() && github.workflow == 'slow' && ${bot}`,
    );
    for (const text of [ci, slow])
      expect(jobOf(text)).toContain('uses: ./.github/workflows/wake-queue.yml');
    expect(wake).toContain('actions/workflows/merge-queue.yml/dispatches"');
    expect(wake).toContain('-f ref=main -f "inputs[run]=$GITHUB_RUN_ID"');
    // A failure would turn the run of a green train red.
    expect(wake).not.toContain('exit 1');
    // The queue would read a run that has not ended as pending, and stop.
    expect(queue).toContain('RUN: ${{ inputs.run }}');
  });
});

describe('already-tested.sh', () => {
  const run = (trees: Readonly<Record<string, string>>, status = 0, asked = 'runs'): string => {
    const dir = mkdtempSync(join(tmpdir(), 'tested-'));
    try {
      writeFileSync(
        join(dir, 'gh'),
        `#!/usr/bin/env bash\nif [[ "$2" == *runs* ]]; then [[ "$2" == *"${asked}"* ]] || exit 0; echo "${Object.keys(trees).join('\n')}"; exit ${status}; fi\ncase "$2" in\n${Object.entries(
          trees,
        )
          .map(([sha, tree]) => `*/${sha}) echo ${tree};;`)
          .join('\n')}\nesac\n`,
      );
      chmodSync(join(dir, 'gh'), 0o755);
      return spawnSync('bash', [root('tools/ci/already-tested.sh')], {
        cwd: root(''),
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, GITHUB_REPOSITORY: 'o/r' },
        encoding: 'utf8',
      }).stdout.trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], {
    cwd: root(''),
    encoding: 'utf8',
  }).stdout.trim();

  it('says so only for the very same files', () => {
    expect(run({ aaa: 'other', bbb: tree })).toBe('done=true');
    expect(run({ aaa: 'other' })).toBe('done=false');
  });
  it('asks only for runs that the queue started, since a pull request run skips the slow tests', () => {
    expect(run({ aaa: tree }, 0, 'event=workflow_dispatch')).toBe('done=true');
    expect(run({ aaa: tree }, 0, 'event=pull_request')).toBe('done=false');
  });
  it('lets everything run when it cannot tell', () => {
    expect(run({})).toBe('done=false');
    expect(run({ aaa: tree }, 1)).toBe('done=false');
  });
});

function existsInfraWorkflow(): boolean {
  return readdirSync(root('.github/workflows')).includes('infra.yml');
}

describe('scheduled workflows report failures', () => {
  for (const [file, job] of [
    ['.github/workflows/system.yml', 'system'],
    ['.github/workflows/compat.yml', 'compat'],
    ['.github/workflows/nightly-load.yml', 'load'],
    ['.github/workflows/mutation.yml', 'mutation'],
  ] as const) {
    it(`${file} opens or closes one issue from a report job`, () => {
      const text = read(file);
      const report = text.slice(text.indexOf('\n  report:\n'));
      expect(report).toContain(`needs: ${job}`);
      expect(report).toContain('issues: write');
      expect(report).toContain('if: ${{ always()');
      expect(report).toContain(`RESULT: \${{ needs.${job}.result }}`);
      expect(report).toContain('tools/ci/scheduled-issue.sh');
    });
  }

  it('scheduled-security keeps its own per-breach issues', () => {
    expect(read('.github/workflows/scheduled-security.yml')).toContain('gh issue create');
  });
});

describe('the crawler simulation runs three days every night', () => {
  // Review of #855: CI simulates one day, so only this run checks that the detail queue stays
  // drained from day 3 while the lists keep their turn.
  it('nightly-load runs list-first-sim with T821_SIM_DAYS=3, also after an earlier step failed, and reports it', () => {
    const text = read('.github/workflows/nightly-load.yml');
    const step = text.slice(text.indexOf('        id: crawl\n'), text.indexOf('\n  report:\n'));
    expect(step).toContain('apps/workers/src/discovery/list-first-sim.int.test.ts');
    expect(step).toContain("T821_SIM_DAYS: '3'");
    expect(step).toContain('if: ${{ !cancelled() }}');
    expect(step).toContain('DATABASE_URL:');
    expect(text).toContain("steps.crawl.outcome == 'failure' &&");
    // The variable the workflow sets is the one the test reads.
    expect(read('apps/workers/src/discovery/list-first-sim.int.test.ts')).toContain(
      "process.env['T821_SIM_DAYS']",
    );
  });
});

describe('nightly-flake stays inside its time limit', () => {
  // Three nights in a row inside the limit is read from the runs; this holds the split that does it.
  it('splits the integration run into shards and expects a file from each (T-833 AC 3)', () => {
    const text = read('.github/workflows/nightly-flake.yml');
    expect(text).toContain('--shard=${SHARD}/3');
    expect(text).toContain('shard: [1, 2, 3]');
    // 3 unit runs, whole, and 3 integration runs of 3 shards each.
    expect(text).toContain('--expect 12 ');
    expect(text).toContain('flake/${SUITE}-${SEED}-${SHARD}.json');
  });
});

describe('scheduled-issue.sh', () => {
  const run = (result: string, openIssue: string, ...more: string[]): string[] => {
    const dir = mkdtempSync(join(tmpdir(), 'sched-'));
    try {
      const log = join(dir, 'calls.log');
      writeFileSync(
        join(dir, 'gh'),
        `#!/usr/bin/env bash\necho "$*" >> "${log}"\nif [ "$1 $2" = "issue list" ]; then echo "${openIssue}"; fi\n`,
      );
      chmodSync(join(dir, 'gh'), 0o755);
      const r = spawnSync(
        'bash',
        [root('tools/ci/scheduled-issue.sh'), 'nightly x', result, ...more],
        {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH ?? ''}`,
            GITHUB_REPOSITORY: 'o/r',
            GITHUB_RUN_ID: '42',
          },
          encoding: 'utf8',
        },
      );
      expect(r.status).toBe(0);
      return readFileSync(log, 'utf8').trim().split('\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('opens an issue with the run link on failure when none is open', () => {
    const calls = run('failure', '');
    const create = calls.find((c) => c.startsWith('issue create'));
    expect(create).toContain('Scheduled run failed: nightly x');
    expect(create).toContain('/actions/runs/42');
  });

  // T-833: a red night says which step to look at.
  it('names the failing step when it is given one', () => {
    const calls = run('failure', '7', 'API load baseline');
    expect(calls.join('\n')).toContain('failed at the step "API load baseline"');
  });

  it('comments on the open issue instead of opening a second one', () => {
    const calls = run('failure', '7');
    expect(calls.some((c) => c.startsWith('issue create'))).toBe(false);
    expect(calls.some((c) => c.startsWith('issue comment 7'))).toBe(true);
  });

  it('closes the open issue on success and does nothing when none is open', () => {
    expect(run('success', '7').some((c) => c.startsWith('issue close 7'))).toBe(true);
    expect(run('success', '').some((c) => /^issue (close|create|comment)/u.test(c))).toBe(false);
  });

  it('leaves the issue alone on cancelled or skipped', () => {
    expect(run('cancelled', '7').some((c) => /^issue (close|create|comment)/u.test(c))).toBe(false);
  });
});

describe('mobile-changed.sh', () => {
  const git = (cwd: string, ...args: string[]): void => {
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd });
  };

  it('compares with where the branch left main when no base is given, and says yes on main', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mobile-'));
    const changed = (): string =>
      spawnSync('bash', [root('tools/ci/mobile-changed.sh'), ''], {
        cwd: dir,
        encoding: 'utf8',
      }).stdout.trim();
    const commit = (file: string): void => {
      writeFileSync(join(dir, file), 'x');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'x');
    };
    try {
      git(dir, 'init', '-q', '-b', 'main');
      commit('a.txt');
      expect(changed()).toBe('mobile=true');
      git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      expect(changed()).toBe('mobile=true');
      commit('b.txt');
      expect(changed()).toBe('mobile=false');
      commit('pnpm-lock.yaml');
      expect(changed()).toBe('mobile=true');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
