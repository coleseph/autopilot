# Branch protection for `main` (applied by cole)

T-003 adds the workflows, but only the repository owner can change branch protection. Apply this once, after the first green `ci` run (so the check names exist). Because one aggregate job (`ci-ok`) fans in every other job, adding a job later never needs a settings change.

## Settings (Settings > Branches > Branch protection rule for `main`)

- Require a pull request before merging.
  - Required approving reviews: **0** while D-22 (runner self-merge) is in force. Doc 05 section 5 asks for 1; raise it to 1 before public launch (T-510 checks it), once a second GitHub account does the reviewing.
  - Require review from Code Owners: **off for now**. Every pull request is opened from the `coleseph` account, which is also the only code owner, and GitHub does not let an author approve their own pull request. Turned on today, it would stop every merge. The `test-lock` check and the merge queue enforce the watchdog's review instead.
- Require status checks to pass: **`ci-ok`** and **`CodeQL`** (CodeQL is its own workflow, so it cannot sit under `ci-ok`). Two checks carry that name: the job from GitHub Actions (app 15368) and the code-scanning result (app 57789), which is the one that fails on a new alert. `ci-ok` is the only gate of `ci.yml`: since T-809 it waits for the slow tests (`slow`: `fixtures-e2e`, the T-728 system test and the Android build; on a pull request the merge queue runs those after approval, see [merge-queue.md](./merge-queue.md). If merging by hand is ever allowed, require **`slow-ok`** as well: `ci-ok` on a pull request does not include them) and `infra` (which does its work only when `infra/`, the lockfile or `ci.yml` changed and reports success otherwise). A test in `tools/ci/ci-gate.test.ts` fails if any job in `ci.yml` is missing from its `needs`.
- Require branches to be up to date (strict): **off**. A `ci` run takes 20 to 60 minutes, so strict mode would let through only one pull request per run. The merge queue asks for a fresh run when what landed can affect the branch ([merge-queue.md](./merge-queue.md)).
- Require linear history (squash merges only).
- Do not allow force pushes or deletions. Include administrators.
- Secret scanning and push protection stay on (already enabled).
- Dependabot: `.github/dependabot.yml` covers `github-actions` and `npm`; also enable Dependabot security updates in Settings > Code security.
- **Landing an update pull request (T-893).** An action update edits `.github/`, so the test lock holds it like any other workflow edit, and Dependabot cannot write the reason. The watchdog does both: add `## Test changes` to the pull request body (which actions moved, from what to what, that each is pinned by commit, and what the release notes say changed), then post the verdict with `Test changes: approved` and re-run the failed job. Dependabot may rewrite the body when it rebases; add the section again. Nothing in the lock is relaxed for these pull requests.
- **The 7-day waiting period (T-893).** CI refuses a pull request that adds a version under 7 days old to `pnpm-lock.yaml` (`tools/ci/lockfile-age.ts`, `deps` job). Without this, one hand update made every scheduled npm run fail, because Dependabot's cooldown also rejects what is already locked. When adding a package by hand, use `pnpm add <name> --config.minimum-release-age=10080`, or name an older version. A security fix that cannot wait, including a Dependabot security update (they skip the cooldown), goes in `tools/ci/lockfile-age-exceptions.json` as `{"package": "name@version", "reason": "...", "until": "YYYY-MM-DD"}`; the next scheduled run fails until that version is 7 days old.
- **Failed Dependabot runs** open an issue named `Scheduled run failed: Dependabot <ecosystem>` (`.github/workflows/dependabot-watch.yml`, daily).

## One-shot equivalent

```bash
gh api -X PUT repos/coleseph/autopilot/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": {
    "strict": false,
    "checks": [
      { "context": "ci-ok", "app_id": 15368 },
      { "context": "CodeQL", "app_id": 15368 },
      { "context": "CodeQL", "app_id": 57789 }
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0, "require_code_owner_reviews": false },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
```

## What the gates are

| Check            | Fails the PR when                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `ci-ok`          | any job below is not successful                                                                                 |
| `slow`           | one of `slow.yml` fails: the next two rows and the Android build. Not run by `ci` on a pull request             |
| `fixtures-e2e`   | a Playwright journey against the ATS fixtures fails                                                             |
| `system`         | the T-728 system test fails or takes longer than 10 minutes (`.github/workflows/system.yml`)                    |
| `infra`          | infra typecheck, synth snapshots, cdk-nag or Checkov fail (only when infra or the lockfile changed)             |
| `install`        | the lockfile is not deduped or `--frozen-lockfile` fails                                                        |
| `typecheck`      | `pnpm typecheck` fails                                                                                          |
| `lint`           | ESLint, Prettier or dependency-cruiser fails                                                                    |
| `test-lock`      | an existing test, limit or gate changed without a reason in the PR body and the watchdog's approval             |
| `unit`           | 3 shards: the Vitest unit or app-client project fails                                                           |
| `integration`    | 5 shards, one database each (pinned by digest): tests fail on Postgres 16 + pgvector, or an outbound call works |
| `semgrep`        | any custom rule in `.semgrep/` or an OWASP/TypeScript pack rule matches                                         |
| `gitleaks`       | a secret appears in the PR's commit range                                                                       |
| `deps`           | critical advisory older than 7 days, high older than 30 days, a banned package, or a disallowed licence         |
| `security-docs`  | the T-005 register check, generated S3 rule staleness, or ADR lint fails                                        |
| `workflow-lint`  | actionlint or zizmor findings, or any `uses:` not pinned to a commit SHA                                        |
| `gates-selftest` | a seeded violation is no longer caught by gitleaks or Semgrep                                                   |
| `rls-drift`      | a user table without a forced RLS policy, a permissive policy, or a cross-tenant read or write succeeds         |
| `authz-matrix`   | a route answers the wrong user, anonymous or the extension, or a non-public route has no fixture                |

## Maintaining the gates

- Tool versions and checksums live in `tools/ci/versions.env`; `tools/ci/install-tools.sh` verifies each download.
- To bump an action, resolve the new tag to a commit SHA (`git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag>`) and keep the `# vX.Y.Z` comment. Dependabot does this weekly.
- Custom Semgrep rules live in `.semgrep/<rule>.yml` with a sibling `<rule>.ts` of `// ruleid:` and `// ok:` cases. The S3 field rules are generated from the classification register: run `python3 tools/ci/gen-s3-fields.py` after the register changes.
- Run all gate self-tests locally with `pnpm ci:selftest` (needs `gitleaks` and `semgrep` on PATH).

## Scheduled workflows

The nightly `system`, `nightly-load` and `scheduled-security` runs cannot block a PR, so a failure would only show on the Actions tab. `system` and `nightly-load` have a `report` job (`tools/ci/scheduled-issue.sh`) that opens one issue titled "Scheduled run failed: <name>" (label `scheduled-failure`) with the run link, comments on it for each further failed run, and closes it on the next green run. Cancelled runs change nothing. `scheduled-security` keeps its own per-breach issues.
