/** Static checks on what the deploy workflow is allowed to be (T-702 section 8; ADR-0001 OIDC only). */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig, PROMOTION_ORDER } from '../../infra/src/config.js';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const workflow = readFileSync(root('.github/workflows/deploy.yml'), 'utf8');

const job = (name: string): string => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(0);
  const next = /\n {2}[a-z]+:\n/u.exec(workflow.slice(start + 1));
  return workflow.slice(start, next === null ? undefined : start + 1 + next.index);
};

describe('deploy workflow', () => {
  it('has no long-lived AWS keys and no secrets context', () => {
    expect(workflow).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|secrets\./u);
  });

  it('never runs on pull_request_target and only the three deploy jobs and attest get an OIDC token', () => {
    expect(workflow).not.toContain('pull_request_target');
    expect(workflow.match(/id-token: write/gu) ?? []).toHaveLength(4);
    for (const name of ['dev', 'staging', 'prod']) {
      expect(job(name)).toContain('id-token: write');
      expect(job(name)).toContain(`environment: ${name}`);
      expect(job(name)).toContain(`role/autopilot-${name}-github-deploy`);
    }
    expect(job('plan')).not.toContain('id-token');
  });

  it('promotes in order and rebuilds nothing past dev', () => {
    expect(job('staging')).toContain('needs: [dev, attest]');
    expect(job('prod')).toContain('needs: staging');
    for (const name of ['staging', 'prod']) {
      expect(job(name)).toContain('tools/deploy/promote-images.sh');
      expect(job(name)).not.toContain('push-images.sh');
      expect(job(name)).not.toContain('docker build');
      // The commit comes only from the previous job; github.sha is allowed for the attestation check
      // alone (ATTEST_RUN_SHA), which never selects what is deployed.
      expect(job(name).replace('ATTEST_RUN_SHA: ${{ github.sha }}', '')).not.toMatch(
        /inputs\.commit|github\.sha/u,
      );
      expect(job(name)).toContain('tools/deploy/verify-commit.sh');
      expect(job(name).indexOf('verify-commit.sh')).toBeLessThan(
        job(name).indexOf('configure-aws-credentials'),
      );
    }
    expect(job('dev')).toContain('push-images.sh');
    expect(job('staging')).toContain('SRC_IMAGES: ${{ needs.dev.outputs.images }}');
    expect(job('prod')).toContain('SRC_IMAGES: ${{ needs.staging.outputs.images }}');
  });

  it('signs provenance for each built image digest in a job of its own (CO-23, TM-SUP-02)', () => {
    const attest = job('attest');
    expect(attest).toContain('needs: dev');
    // The signing token never shares a runner with AWS credentials, a checkout or project code.
    expect(attest).toMatch(/id-token: write\n\s+attestations: write/u);
    expect(attest.match(/id-token: write/gu) ?? []).toHaveLength(1);
    expect(attest).not.toMatch(
      /environment:|role-to-assume|configure-aws-credentials|actions\/checkout|pnpm|run:/u,
    );
    expect(attest).toContain('app: [api, workers, web, employer, admin, runner]');
    expect(attest).not.toContain('clamav');
    expect(attest).toContain('actions/attest-build-provenance@');
    expect(attest).toContain(
      'subject-digest: ${{ fromJSON(needs.dev.outputs.images)[matrix.app] }}',
    );
    expect(attest).toContain('autopilot/${{ matrix.app }}');
    // Only the attest job may write attestations.
    const code = workflow
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#'))
      .join('\n');
    expect(code.match(/attestations: write/gu) ?? []).toHaveLength(1);
  });

  it('pins every action in the attest job by commit sha', () => {
    for (const line of job('attest')
      .split('\n')
      .filter((l) => l.includes('uses:'))) {
      expect(line).toMatch(/uses: [\w./-]+@[0-9a-f]{40} # v\d/u);
    }
  });

  it('promotes only after attestation, and verifies it with a read-only token (CO-23)', () => {
    expect(job('staging')).toContain('needs: [dev, attest]');
    expect(job('staging')).toContain("needs.attest.result == 'success'");
    expect(job('prod')).toContain('needs: staging');
    for (const name of ['staging', 'prod']) {
      const j = job(name);
      expect(j).toContain('attestations: read');
      expect(j).not.toContain('attestations: write');
      expect(j).toContain('GH_TOKEN: ${{ github.token }}');
      expect(j).toContain('ATTEST_REPO: ${{ github.repository }}');
      // The provenance records the run's sha, so an older-commit redeploy still verifies.
      expect(j).toContain('ATTEST_RUN_SHA: ${{ github.sha }}');
      expect(j.indexOf('promote-images.sh')).toBeGreaterThan(j.indexOf('ATTEST_REPO'));
    }
  });

  it('gives every synth every environment account (the app refuses a partial set)', () => {
    for (const env of ['DEV', 'STAGING', 'PROD'])
      expect(workflow).toContain(`CDK_${env}_ACCOUNT: \${{ vars.AWS_${env}_ACCOUNT_ID }}`);
  });

  it('only deploys what a successful push run of this repository passed', () => {
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(workflow).toContain("github.event.workflow_run.event == 'push'");
    expect(workflow).toContain('head_repository.full_name == github.repository');
    // Never check out the triggering run's own head (semgrep workflow-run-target-code-checkout).
    expect(workflow).not.toMatch(/ref:\s*\$\{\{[^}]*workflow_run\.head/u);
  });

  it('verifies the commit is on main and passed ci before any AWS credential is requested', () => {
    const verify = workflow.indexOf('tools/deploy/verify-commit.sh');
    const creds = workflow.indexOf('aws-actions/configure-aws-credentials');
    expect(verify).toBeGreaterThan(0);
    expect(verify).toBeLessThan(creds);
    expect(workflow).toContain('fetch-depth: 0');
  });

  it('passes the Gmail settings to every environment job', () => {
    for (const [name, env] of [
      ['dev', 'DEV'],
      ['staging', 'STAGING'],
      ['prod', 'PROD'],
    ] as const)
      for (const k of ['CLIENT_ID', 'PUSH_SERVICE_ACCOUNT', 'PUSH_TOPIC', 'PUSH_SUBSCRIPTION'])
        expect(job(name)).toContain(`CDK_${env}_GMAIL_${k}: \${{ vars.AWS_${env}_GMAIL_${k} }}`);
  });

  it('is skipped until an account is configured', () => {
    for (const [name, env] of [
      ['dev', 'DEV'],
      ['staging', 'STAGING'],
      ['prod', 'PROD'],
    ] as const)
      expect(job(name)).toContain(`vars.AWS_${env}_ACCOUNT_ID != ''`);
  });
});

describe('pinned ClamAV image', () => {
  const lines = readFileSync(root('deploy/clamav.ref'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.startsWith('#'));

  it('is one reference pinned by digest', () => {
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^clamav\/clamav@sha256:[0-9a-f]{64}$/u);
  });
});

describe('push-images.sh', () => {
  const script = readFileSync(root('tools/deploy/push-images.sh'), 'utf8');

  it('fails on any error, tags by commit sha and refuses CRITICAL findings', () => {
    expect(script).toContain('set -euo pipefail');
    expect(script).toContain('"$REGISTRY/autopilot/$repo:$GIT_SHA"');
    expect(script).toContain('CRITICAL');
    expect(script).not.toMatch(/:latest|--force/u);
  });
});

describe('verify-commit.sh', () => {
  const script = readFileSync(root('tools/deploy/verify-commit.sh'), 'utf8');

  it('fails closed: full sha, ancestor of origin/main, ci-ok success', () => {
    expect(script).toContain('set -euo pipefail');
    expect(script).toContain('git merge-base --is-ancestor "$COMMIT" origin/main');
    expect(script).toContain('select(.name == "ci-ok")');
    expect(script).toContain('!= "success"');
  });

  describe('against a real checkout (no remote, so no fetch can happen)', () => {
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const setup = (conclusion: string): { dir: string; main: string; side: string } => {
      const dir = mkdtempSync(join(tmpdir(), 'verify-commit-'));
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'config', 'user.email', 't@example.test');
      git(dir, 'config', 'user.name', 't');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'main');
      const main = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'checkout', '-q', '-b', 'side');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'side');
      const side = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'update-ref', 'refs/remotes/origin/main', main);
      // A stand-in for gh that answers the check-runs query with the given conclusion.
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho '${conclusion}'\n`);
      chmodSync(join(dir, 'gh'), 0o755);
      return { dir, main, side };
    };
    const run = (dir: string, commit: string): { status: number | null; err: string } => {
      const r = spawnSync('bash', [root('tools/deploy/verify-commit.sh')], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: `${dir}:/usr/bin:/bin`, COMMIT: commit, REPOSITORY: 'o/r', GH_TOKEN: 'x' },
      });
      return { status: r.status, err: r.stderr };
    };

    it('accepts a commit on main with ci-ok success', () => {
      const { dir, main } = setup('success');
      try {
        expect(run(dir, main).status).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('refuses a commit that is not on main, and a ci-ok that is not success', () => {
      const ok = setup('success');
      try {
        const r = run(ok.dir, ok.side);
        expect(r.status).toBe(1);
        expect(r.err).toContain('not on main');
      } finally {
        rmSync(ok.dir, { recursive: true, force: true });
      }
      const red = setup('failure');
      try {
        const r = run(red.dir, red.main);
        expect(r.status).toBe(1);
        expect(r.err).toContain("'failure'");
      } finally {
        rmSync(red.dir, { recursive: true, force: true });
      }
    });

    it('fails closed when the checkout has no origin/main', () => {
      const { dir, main } = setup('success');
      try {
        git(dir, 'update-ref', '-d', 'refs/remotes/origin/main');
        const r = run(dir, main);
        expect(r.status).toBe(1);
        expect(r.err).toContain('origin/main is not in this checkout');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

/**
 * A setting that loadConfig reads but the deploy job does not pass is silently unset in every
 * pipeline deploy, so a hand `cdk deploy` that set it is undone by the next merge (T-892).
 */
describe('settings the deploy workflow passes to cdk (T-892)', () => {
  /** Looked up by loadConfig, deliberately not a workflow variable. */
  const NOT_PASSED: Record<string, string> = {
    Region: 'every environment is us-east-1, which the workflow and its registry assume',
  };
  /** Passed as a fixed value in the workflow, not from a repository variable. */
  const FIXED: Record<string, string> = {
    // Phone pairing stays off until the mobile launch gate (T-943); prod needs an explicit value.
    MobileRedirectUris: 'none',
  };
  const config = readFileSync(root('infra/src/config.ts'), 'utf8');

  /** Names as config.ts writes them, plus what a run records, so a conditional lookup counts too. */
  const settings = (): string[] => {
    const names = new Set([...config.matchAll(/`\$\{name\}([A-Z]\w*)`/gu)].map((m) => m[1] ?? ''));
    for (const env of PROMOTION_ORDER) {
      loadConfig(env, (key) => {
        names.add(key.slice(env.length));
        return undefined;
      });
    }
    return [...names].filter((n) => !(n in NOT_PASSED)).sort();
  };
  const snake = (name: string): string => name.replace(/([A-Z])/gu, '_$1').toUpperCase();

  it('T-892 AC 2: every lookup in config.ts has the form this test can read', () => {
    expect(config.match(/\blookup\((?!`\$\{name\}[A-Z]\w*`\))[^)]*\)/gu)).toBeNull();
    expect(settings()).toContain('MobileRedirectUris');
    expect(settings()).toContain('GmailClientId');
  });

  it.each(PROMOTION_ORDER)('T-892 AC 1: the %s deploy gets every setting', (env) => {
    const missing = settings().filter((name) => {
      const variable = `${env.toUpperCase()}${snake(name)}`;
      const github = name === 'Account' ? `${variable}_ID` : variable;
      const value = FIXED[name] ?? `\${{ vars.AWS_${github} }}`;
      const line = `CDK_${variable}: ${value}\n`;
      // The account ids sit in the workflow-wide env: every synth needs all three.
      return !(name === 'Account' ? workflow : job(env)).includes(line);
    });
    expect(missing).toEqual([]);
  });

  it('T-892 AC 3: the configuration section of the deploy runbook lists the same names', () => {
    const runbook = readFileSync(root('docs/runbooks/deploy.md'), 'utf8');
    const section = /\n## Configuration\n([\s\S]*?)\n## /u.exec(runbook)?.[1] ?? '';
    const listed = [...section.matchAll(/`AWS_<ENV>_([A-Z0-9_]+)`/gu)].map((m) => m[1] ?? '');
    const expected = settings().map((n) => snake(n).slice(1) + (n === 'Account' ? '_ID' : ''));
    expect([...new Set(listed)].sort()).toEqual(expected.sort());
  });
});
