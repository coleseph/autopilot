/** Static checks on what the deploy workflow is allowed to be (T-702 section 8; ADR-0001 OIDC only). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const workflow = readFileSync(root('.github/workflows/deploy.yml'), 'utf8');

describe('deploy workflow', () => {
  it('has no long-lived AWS keys and no secrets context', () => {
    expect(workflow).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|secrets\./u);
  });

  it('never runs on pull_request_target and only the dev job can get an OIDC token', () => {
    expect(workflow).not.toContain('pull_request_target');
    const tokens = workflow.match(/id-token: write/gu) ?? [];
    expect(tokens).toHaveLength(1);
    expect(workflow.indexOf('id-token: write')).toBeGreaterThan(workflow.indexOf('  dev:\n'));
  });

  it('only deploys what a successful push run of this repository passed', () => {
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(workflow).toContain("github.event.workflow_run.event == 'push'");
    expect(workflow).toContain('head_repository.full_name == github.repository');
    expect(workflow).toContain('environment: dev');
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

  it('is skipped until an account is configured', () => {
    expect(workflow).toContain("vars.AWS_DEV_ACCOUNT_ID != ''");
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
});
