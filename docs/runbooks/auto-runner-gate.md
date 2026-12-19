# Auto runner go-live gate (T-409)

The Auto lane stays off for everyone until `docs/security/auto-runner/gate-status.json` shows all three pieces of evidence. `pnpm exec tsx tools/auto-gate/gate.ts` prints what is missing and exits non-zero until the gate is met.

## 1. Fixture soak (100 consecutive clean runs)

Run `pnpm --filter @autopilot/runner soak 100`. It drives the real runner logic against the fake ATS fixtures (never a real employer) across fillable variants, challenge-before-click, challenge-after-click and refused-gate scenarios.

A run is clean when the outcome matches the scenario, challenge variants make zero page actions, and no submission was accepted that should not exist. Any wrong submit or failure resets the count to 0. Record the result in `fixtureSoak.consecutiveCleanRuns`.

The soak uses a dev-only serialization shim. The production container bundle is built with esbuild without name keeping, and is never run through tsx.

## 2. Supervised real runs (20)

cole runs 20 real applications on his own account only: set the `auto_runner` flag override for his user id alone, watch each attempt, and check the confirmation page. Count only runs that ended correctly. Any wrong submit, unknown outcome or challenge mishandling resets `supervisedRuns.count` to 0 and needs a fix and a new design note.

## 3. Watchdog review

The watchdog (Opus) reviews the runner, launcher and gate code and records the date in `watchdogReviewOn`.

## Opening to others

Only when `gate.ts check` passes: record `openedForOthersOn`, then widen the `auto_runner` flag. The per-user kill switch and global kill switch stay available at all times (CO-8).

## Notes

- `fixtureSoak.commit` must be the commit that is then deployed. Re-soak after any runner or adapter change.
- The JSON file is evidence, not enforcement. TODO(T-409): when `autoAvailable` for users other than the owner is built, it must read an ops DB flag (for example `auto.open_to_all`, written through `app_set_global_flag` and added to its allowlist then), set only after `gate.ts check` passes.
