/** T-939 D1/D6: a release refuses to start unless its signing environment is protected. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, 'mobile-env-check.sh');
const bin = mkdtempSync(join(tmpdir(), 'mobile-env-'));
afterAll(() => {
  rmSync(bin, { recursive: true, force: true });
});
// `gh api <path>` prints $MOCK_ENV for the environment and $MOCK_POLICIES for its policies.
writeFileSync(
  join(bin, 'gh'),
  [
    '#!/usr/bin/env bash',
    'case "$2" in',
    '  *deployment-branch-policies*) [ "$MOCK_POLICIES" = error ] && exit 1; echo "$MOCK_POLICIES" ;;',
    '  *) [ "$MOCK_ENV" = error ] && exit 1; echo "$MOCK_ENV" ;;',
    'esac',
    '',
  ].join('\n'),
);
chmodSync(join(bin, 'gh'), 0o755);

const PROTECTED = {
  can_admins_bypass: false,
  protection_rules: [
    { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'x' } }] },
  ],
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
};
const TAGS = { total_count: 1, branch_policies: [{ name: 'mobile-v*', type: 'tag' }] };

function check(env: unknown, policies: unknown) {
  const r = spawnSync('bash', [SCRIPT, 'mobile-release'], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      REPO: 'owner/repo',
      MOCK_ENV: typeof env === 'string' ? env : JSON.stringify(env),
      MOCK_POLICIES: typeof policies === 'string' ? policies : JSON.stringify(policies),
    },
  });
  return { code: r.status, err: r.stderr };
}

describe('the signing environment is protected before a release starts (T-939, AC 1)', () => {
  it('passes a reviewed, tag-only environment that admins cannot bypass', () => {
    expect(check(PROTECTED, TAGS)).toEqual({ code: 0, err: '' });
  });

  it('refuses a missing, unreviewed, bypassable or branch-deployable environment', () => {
    const cases: [unknown, unknown, string][] = [
      ['error', TAGS, 'does not exist'],
      [PROTECTED, 'error', 'cannot be read'],
      [{ ...PROTECTED, protection_rules: [] }, TAGS, 'no required reviewer'],
      [
        { ...PROTECTED, protection_rules: [{ type: 'required_reviewers', reviewers: [] }] },
        TAGS,
        'no required reviewer',
      ],
      [{ ...PROTECTED, can_admins_bypass: true }, TAGS, 'bypass'],
      [{ ...PROTECTED, deployment_branch_policy: null }, TAGS, 'does not limit'],
      [PROTECTED, { branch_policies: [] }, 'only tags'],
      [PROTECTED, { branch_policies: [{ name: 'main', type: 'branch' }] }, 'only tags'],
      [
        PROTECTED,
        {
          branch_policies: [
            { name: 'mobile-v*', type: 'tag' },
            { name: '*', type: 'tag' },
          ],
        },
        'only tags',
      ],
      ['not json', TAGS, 'no required reviewer'],
    ];
    for (const [env, policies, why] of cases) {
      const r = check(env, policies);
      expect(r.code, why).toBe(1);
      expect(r.err, why).toContain(why);
    }
  });
});
