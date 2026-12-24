# Merge queue and test lock (T-809)

Ordering merges, renumbering migrations and rebuilding generated files are done by code, not by a session.

## Landing a pull request

1. On the branch, run `pnpm merge:prep --queue`. It
   - merges `origin/main` (never a rebase, so an approval keeps its commit);
   - gives the branch's own migrations the next free numbers and a journal `when` later than main's, and renames their tags in the files the branch changed;
   - rebuilds the drizzle snapshot, the lockfile and the traceability matrix when they moved;
   - commits, pushes, and adds the `merge-queue` label.
2. Leave it. The `merge-queue` workflow runs from main after each finished `ci` run and every ten minutes, and lands what is ready, lowest number first. To start it at once: `gh api -X POST repos/coleseph/autopilot/actions/workflows/merge-queue.yml/dispatches -f ref=main`.
3. Run step 1 again only when it comments that the branch conflicts with main. Main moving on is not a reason to: the merge train below tests the branch with the new main.

`merge:prep` stops, with the branch as it was, when a file it cannot rebuild conflicts or when the branch changes a migration that is already merged.

Do not merge with the GitHub button or `pulls/N/merge`.

## What the queue checks

A labelled pull request from this repository lands when:

- `ci-ok`, the `CodeQL` job and the code-scanning result (also named `CodeQL`) passed on its head commit;
- it merges into main without a conflict;
- the watchdog approved the change as it now stands, when it touches an invariant carrier (doc 09 section 3) or the test lock holds something. Taking main or renumbering a migration keeps the approval; any other edit voids it;
- the second reviewer approved it, when its number is odd, with a comment that starts `Second Opus review: APPROVED at <sha>`. The same rule voids it;
- neither reviewer's last verdict asks for changes. One reviewer's approval does not lift the other's request;
- the last finished `ci` run on main passed. The pull request that repairs main carries `fixes-main`, which also puts it first.

## The merge train

A ready pull request lands at once when nothing that landed since it last took main can affect it: no common file, no common workspace, no workspace that one side builds on, and no build or CI file on one side with code on the other.

The others are tested together. The queue merges up to ten of them, in order, onto main in the branch `merge-train`, and runs `ci` and `CodeQL` on it once.

- Both pass: it lands them all, one squash commit each, and checks that main now holds exactly the files the train tested.
- One fails: it tries the first half, and so on. A pull request that fails alone on top of main gets a comment and waits for a push; the rest carry on.
- Main moves, or a pull request on the train is pushed to, unlabelled or loses its approval: it drops the train and builds a new one.
- One that conflicts with another ahead of it stays off until that one landed. Then it gets the comment about the conflict.

Never push to `merge-train`; the queue deletes and rebuilds it.

## Checks and tokens

A check that is `missing` makes the pull request wait. Both `CodeQL` checks run on every pull request, docs-only ones included, so a missing one means the run did not start: look for a merge conflict first (GitHub starts no checks on a conflicted pull request), then run step 1 again.

After landing something, the workflow starts `ci`, `CodeQL` and `setup-cloud` on main, because GitHub does not start push workflows for merges made with a workflow's token.

A workflow's token may not change files under `.github/workflows`. The queue logs those pull requests, and the watchdog lands them with `pnpm merge:next` from a session: the same code and the same checks. When main moved, that starts a train; run it again once the train passed. `pnpm merge:next --dry-run` prints what the queue would do.

## Test lock

The `test-lock` job holds a pull request that

- removes or edits lines of an existing test, deletes one, or adds a skip (moving a test between files, re-indenting it or adding a trace id to its title is free);
- loosens a limit: coverage floors, mutation floors, lint budget, web performance budgets;
- changes gate configuration (workflows, Semgrep, ESLint, Vitest, `tools/ci`, `tools/merge` and the like) or an existing `package.json` script.

It passes when the pull request body says what changed and why under `## Test changes`, and the watchdog's verdict comment names the reviewed commit and has the line `Test changes: approved`:

```text
Watchdog Opus review: APPROVED (T-xxx, at 92f5169e)

Test changes: approved
```

A first line that is not a plain approval ("in substance", "but", a condition) counts as changes requested. Put remarks below it.

`pnpm merge:lock` lists what would be held, before you push. When the approval arrives after the job failed, the queue re-runs the job; nobody has to push.

The job runs the base branch's copy of the rules, so a pull request cannot loosen them for itself.

**Limit.** Every session, the watchdog included, posts with the same GitHub account. The lock catches a test that was weakened by mistake or without review. It cannot prove who wrote an approval; that needs a second GitHub account for the reviewer.

## GitHub's own merge queue

GitHub offers it only for repositories owned by an organization ([docs](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)); this one belongs to a personal account. If the repository moves to an organization (a free one is enough while it is public), turn on "Require merge queue" for `main` and delete `merge-queue.yml`. `ci.yml` and `codeql.yml` already run on `merge_group`, and `merge:prep` and the test lock stay as they are.
