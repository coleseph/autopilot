# Merge queue and test lock (T-809)

Ordering merges, renumbering migrations and rebuilding generated files are done by code, not by a session.

## Landing a pull request

1. On the branch, run `pnpm merge:prep --queue`. It
   - merges `origin/main` (never a rebase, so an approval keeps its commit);
   - gives the branch's own migrations the next free numbers and a journal `when` later than main's, and renames their tags in the files the branch changed;
   - rebuilds the drizzle snapshot and the lockfile when they moved (the traceability matrix is never committed), the files built from the data registers, and, when main and the branch both changed them, the API files, the S3 field rules and the infra snapshots (`BUILDS` in `tools/merge/prep.ts`);
   - keeps both sides' new rows where both added whole rows at the same place of a known list (`tools/merge/rows.ts`: the register tables, table owners, retention rules, the db and core index files), and prints their names;
   - merges `docs/plan/trace-reasons.json` by criterion, so only two different changes to the same entry stop it;
   - commits, pushes, and adds the `merge-queue` label.
2. Leave it. The `merge-queue` workflow runs from main after each finished `ci` run and every ten minutes, and lands what is ready, lowest number first. To start it at once: `gh api -X POST repos/coleseph/autopilot/actions/workflows/merge-queue.yml/dispatches -f ref=main`.
3. Run step 1 again only when it comments on the pull request that the branch needs it. Main moving on is not a reason to: the merge train below tests the branch with the new main.

Keep a pull request a draft until it is finished. The queue labels an open pull request by itself once the watchdog approved it as it stands. Take the label off to hold one back: the queue does not put it on a second time.

## Conflicts with main

The queue starts the `merge-prep` workflow for an approved pull request that conflicts with main. That runs `merge:prep` on the branch and pushes the result, so no session is needed. An unreviewed one waits, because a push before the tests passed costs a full `ci` run. When a file conflicts that needs a decision, the workflow comments with its name, and the branch waits for a push.

The first job of the workflow runs the branch's code and has a read-only token. The second has the merge App's token, runs main's code, and pushes only commits that add to the branch. Without the App (below) the queue asks for step 1 in a comment instead.

When both sides lowered the budget of unused exports (`tools/ci/unused-exports-budget.json`), prep takes main's copy, and an approval stays valid as long as no number in it is above main's. CI counts again. Lower it later with `UNUSED_EXPORTS_WRITE=1 pnpm ci:unused-exports`.

`merge:prep` stops, with the branch as it was and the files named, when any other file conflicts (two edits of the same row included), when a generator refuses the merged files, or when the branch changes a migration that is already merged.

Do not merge with the GitHub button or `pulls/N/merge`.

The queue runs when a `ci` or `slow` run ends. GitHub sends no event for runs that the queue itself started, so those wake it with their last job, `wake-queue`. The schedule in `merge-queue.yml` is only a fallback: GitHub can start it hours late.

## What the queue checks

A labelled pull request from this repository lands when:

- `ci-ok`, the `CodeQL` job and the code-scanning result (also named `CodeQL`) passed on its head commit;
- it merges into main without a conflict;
- the watchdog approved the change as it now stands, when it touches an invariant carrier (doc 09 section 3) or the test lock holds something. Taking main, renumbering a migration or rebuilding a generated file (the journal, the snapshot, and the files built from the data registers, listed in `REGISTER_OUTPUTS` and `BUILDS` in `tools/merge/prep.ts`; `pnpm ci:generated` in the `security-docs` job rebuilds each one and compares it in full, and the two infra files are compared by their own tests) keeps the approval (`tools/merge/carry.ts`, logged in the queue run with both commits); any other edit voids it, also one in `pnpm-lock.yaml`, in a migration's SQL or in the journal's own entries;
- the second reviewer approved it, when its number is odd, with a comment that starts `Second Opus review: APPROVED at <sha>`. The same rule voids it;
- neither reviewer's last verdict asks for changes. One reviewer's approval does not lift the other's request;
- the last finished `ci` run on main passed. The pull request that repairs main carries `fixes-main`, which also puts it first.

**What makes every train fail goes first (T-887).** When main is green and the trains fail for a reason that no single pull request can repair, such as two lists that together pass the line budget, the pull request that removes the reason may carry `goes-first`. The watchdog agrees to the label in its review, and its author writes the reason in the body. The label changes the order only: the same checks and reviews apply, and a red main still holds it. It lands as soon as it is ready and drops the train that is being tested.

## Short runs of `ci`

`ci` keeps only `install`, `typecheck`, `lint`, `test-lock`, `gitleaks` and `security-docs`, and leaves the other jobs out, in two cases (T-887). The job `tested` decides (`tools/ci/light.sh`), and on any doubt everything runs:

- **Design documents only.** Every changed file is `docs/design/*.md`. No code reads those, and the one check that does is in `security-docs`. Other documents run everything, because tests read them. Main is let off the same way when such a document lands on files that passed.
- **The branch only took main.** `ci-ok` passed on an earlier head with the same change, by the rule that also carries a review (`tools/merge/took-main.ts`). The merge train then runs every test on the files that land. The queue lands such a branch on the train and nowhere else, also when its own run was a full one.

On a pull request main's copy of the rule decides, with main's packages. The queue does not repeat the decision: it reads from the run whether the tests ran (`coverage` passed), and whatever had a short run lands on the train, design documents aside.

To see a whole run on a branch: `gh api -X POST repos/coleseph/autopilot/actions/workflows/ci.yml/dispatches -f ref=<branch>`.

A test that starts to read `docs/design` has to run in one of the kept jobs, or the first case has to go.

## Slow tests

The browser tests, the full-system test and the Android build (`slow.yml`) do not run on every push. When a pull request is approved and its other checks passed, the queue starts them on the branch, and it lands only when they pass. When they fail, the queue runs the failed jobs once more before it asks for a fix, because the cause is often a download that failed. Image builds and the phone's emulator and iOS builds (`mobile.yml`, `mobile-ios.yml`) start with them and are only shown. A documentation-only change needs none, and a branch that only took main since they passed does not run them again: the train does.

To run them earlier, before asking for a review of something that touches those journeys: `gh api -X POST repos/coleseph/autopilot/actions/workflows/slow.yml/dispatches -f ref=<branch>`. The queue uses that result.

The merge train and main always run everything. A branch from before `slow.yml` existed lands through a train.

## The merge train

A ready pull request lands at once when nothing that landed since it last took main can affect it: no common file, no common workspace, no workspace that one side builds on, and no build or CI file on one side with code on the other. One that took main without changing its own work always rides the train (see the short runs above).

The others are tested together. The queue merges up to ten of them, in order, onto main in the branch `merge-train`, and runs `ci` and `CodeQL` on it once.

- Both pass: it lands them all, one squash commit each, and checks that main now holds exactly the files the train tested. The `ci` run on main then sees that too (`tested`, tools/ci/already-tested.sh) and passes without running them again.
- One fails: its failed jobs run once more. If they fail again, it tries the first half, and so on. When `lint` or `typecheck` finds something wrong, it tries the first half at once: a second run would say the same, and the slow jobs tell nothing new. A pull request that fails alone on top of main gets a comment and waits for a push; the rest carry on.
- The test that failed is one that main does not have and only one pull request on the train brings: that one steps off at once, gets a comment that names the test, and waits for a push. The others start again without it, whole instead of halved, because they cannot fail on a test they do not have (T-887, `tools/merge/own-test.ts`). A test that main has too, even one that a pull request changed, says nothing about who broke it, so that train is halved.
- Main moves, or a pull request on the train is pushed to, unlabelled or loses its approval: it drops the train and builds a new one.
- One whose own lines conflict with another ahead of it stays off until that one landed. Then it gets the comment about the conflict.

**Several migrations on one train (T-887).** Two pull requests that each add a migration always conflict, on the journal and the snapshot, and so do two that move another generated file. So the `merge-train` workflow (`tools/merge/stack.ts`) builds the train. It builds every train of two or more, because two that do not conflict can still break the line budget or the unused-exports budget together:

1. `build` has a read-only token, because it runs the branches' code. In order, it runs `merge:prep` for each pull request, for main as it will be once the ones ahead of it have landed. So the train has the numbers they land with.
2. `publish` has the App's token and runs main's code. It reads the train as data and refuses it unless every change is the one its pull request makes, by the rule that also carries a review (`sameWork` in `tools/merge/carry.ts`). The queue checks this again before it lands anything.

When the train passes, the first one lands. The next one does not merge into the new main by itself, so the queue pushes main to its branch, with exactly the files the train tested as the result (`tools/merge/follow.ts`). That commit needs its own `ci-ok` and `CodeQL` like any other, and then lands without a new train. Its run is the shortest one: `test-lock`, `gitleaks` and `security-docs`. The train that passed has already checked the types and the lint rules of these files, so `install`, `typecheck` and `lint` are left out (`tools/merge/handed-over.ts` decides, from main's copy). When a car further back may have made a gate more lenient, they run, because the train then ran by other rules than the one that lands. Entries in `docs/plan/trace-reasons.json` and a limit that only got tighter do not count as that. So each further one takes about five minutes. Meanwhile nothing else lands, and no other branch is prepared; the log says that they wait for the train.

What this leaves open: the train checks its last state, not the ones in between. Until the last car has landed, main may lack something that a car further back brings, for the types as for the tests. When the train stops halfway, `ci` runs on main and says so.

While a train lands, the ones still on it conflict with main, and the log says `wait: the train that is landing gives it main when its turn comes`. Leave such a branch alone. If someone runs `merge:prep` on it all the same, the queue goes on: that push changes nothing of its own, so the branch gets the train's files on top of it (T-887).

If one of them gets a push that changes its own work, loses its approval or fails a check, the rest of the train is dropped and `ci` runs on main, which then holds a part of what was tested. Without the App the train takes one migration at a time, as before. For one state of main the queue stacks the same commits at most twice, and eight trains in all; after that it goes on with what fits. So a push to one of them costs the others that train, and not their place on the next one. To see what it did, read the newest run of `merge-train`.

**Two that clash (T-887).** `build` also reads what makes two pull requests fail together although each passes alone (`tools/merge/clash.ts`), because finding that out from a failed train takes most of an hour:

- **A new gate.** Every `SECURITY DEFINER` function must pin every gate (`packages/db/src/definer-gates.int.test.ts`). The migration that adds a gate pins it on the functions that exist by then, so a pull request that adds one goes last on the train. Two that each add a gate and a function do not fit: the second stays off, and the job's log names the function and the gate. When the first has landed, the queue tells the second the same in a comment.
- **The budgets of unused exports and of lint.** One that puts a count over its budget, with the ones ahead of it, stays off. For lint these are the size rules (`max-lines`, `max-lines-per-function`, `complexity`), which `tools/ci/lint-size.ts` counts in under half a minute. The author splits the file that is too long, or waits until the count on main is lower.

One that stays off waits for the next train. The first one always goes, so none waits for ever. A train on which nothing conflicts is not stacked and not checked this way.

Never push to `merge-train`; the queue deletes and rebuilds it.

## Checks and tokens

A check that is `missing` makes the pull request wait. Both `CodeQL` checks run on every pull request, docs-only ones included, so a missing one means the run did not start: look for a merge conflict first (GitHub starts no checks on a conflicted pull request), then run step 1 again.

After landing something, the workflow starts `ci` and `CodeQL` on main, because GitHub does not start push workflows for merges made with a workflow's token.

A workflow's own token may not change files under `.github/workflows`, and what it pushes starts no CI. The queue therefore writes as the merge App. Before the App is set up, it logs pull requests that change workflows, and the watchdog lands them with `pnpm merge:next` from a session: the same code and the same checks. `pnpm merge:next --dry-run` prints what the queue would do.

## The merge App (set up by cole, once)

A GitHub App that only this repository uses. Its key can change any code here, workflows included, so it sits in an environment that only runs from `main` can read.

1. Open [the filled-in form](https://github.com/settings/apps/new?name=autopilot-merge-coleseph&url=https%3A%2F%2Fgithub.com%2Fcoleseph%2Fautopilot&public=false&webhook_active=false&contents=write&workflows=write). It asks for two repository permissions, Contents and Workflows, both "Read and write", with the webhook off. Click **Create GitHub App**.
2. On the App's page, copy the **Client ID**. Then create a private key (**Credentials**, **Key pairs**, **New key**). A `.pem` file downloads.
3. Click **Install App**, then **Install** next to your account. Choose **Only select repositories** and pick `autopilot`.
4. In the repository, open [Settings, Environments](https://github.com/coleseph/autopilot/settings/environments) and create `merge-queue`. If it exists already, open it.
   - Under **Deployment branches**, choose selected branches and add the branch `main`. Do this before adding the key. Add no reviewers and no wait timer.
   - Add the environment secret `MERGE_APP_PRIVATE_KEY`: the whole content of the `.pem` file.
   - Add the environment variable `MERGE_APP_CLIENT_ID`: the client ID.
5. Delete the `.pem` file.

The next run of the queue uses it. To turn it off, delete the variable: the queue goes back to its own token. To replace the key, create a new one in the App, overwrite the secret, and delete the old key.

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

`pnpm merge:lock` lists what would be held, before you push. When the approval arrives after the job failed, the queue re-runs the job; nobody has to push. It does so at most three times, and once more for every approval that is newer than the last run. The job carries an approval to a newer commit by the queue's own rule (`tools/merge/carry.ts`), so a train that rebuilds an infra snapshot for its main does not wait for a second review (T-887).

The job runs the base branch's copy of the rules, so a pull request cannot loosen them for itself.

**Limit.** Every session, the watchdog included, posts with the same GitHub account. The lock catches a test that was weakened by mistake or without review. It cannot prove who wrote an approval; that needs a second GitHub account for the reviewer.

## GitHub's own merge queue

GitHub offers it only for repositories owned by an organization ([docs](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)); this one belongs to a personal account. If the repository moves to an organization (a free one is enough while it is public), turn on "Require merge queue" for `main` and delete `merge-queue.yml`. `ci.yml` and `codeql.yml` already run on `merge_group`, and `merge:prep` and the test lock stay as they are.
