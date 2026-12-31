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

## Network size (T-759)

The runner has a network of its own in each environment. Its range was chosen on 2026-12-31, before the first production deploy, because changing the range later replaces the whole network (ADR-0042). The numbers are in `infra/src/constructs/runner-network.ts` (`RUNNER_NETWORK`, `RUNNER_NETWORK_CIDR`) and a test pins every block (`infra/test/runner-network-range.test.ts`).

| What                   | Value                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| Range                  | a /19 (8,192 addresses): dev `10.30.0.0/19`, prod `10.31.0.0/19`, staging `10.32.0.0/19`    |
| Zones                  | blocks laid out for 3, **1 built** in dev, staging and the production pilot                 |
| Each hiring system     | a /24 in each zone: 251 task addresses, of which 240 may hold attempts                      |
| Cap in use             | 25 attempts at once per hiring system: about **1,000 people** (not enforced yet, see below) |
| Most the network holds | 240 at once per hiring system in one zone: about **9,600 people**                           |
| Room                   | 3 systems in 3 zones use 10 of the 32 /24 blocks; 7 more systems fit                        |

**The count of people is an estimate, not a measurement.** It takes one attempt running at once for every 40 people: a person sends at most 5 a day, an attempt may take up to 12 minutes, and a day's sends bunch into a few hours. The pilot records minutes per attempt; put the measured figure in `RUNNER_ATTEMPTS_PER_USER_AT_ONCE` and in this table when it is known.

**Nothing enforces the cap of 25 yet.** `AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR` is read only by infra tests; the launcher and the API do not count running attempts. Until T-759 AC 3 is built, the real stop is the subnet (about 251 task addresses per zone). AC 3 must be built before the first run against a real hiring system, the pilot included.

**Raising the cap** (up to 240) needs no network change: raise `AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR` in review. First check the account's Fargate limit holds three times the new cap with the other services, and ask AWS for more if not. Past 240 the range itself is too small; that is a new network and a planned move, not a setting.

**Going from one zone to three** is a named step before a hiring system opens to everyone, in prod only (dev and staging have two zones of their own and stay at one):

1. Set the repository variable `AWS_PROD_AUTO_RUNNER_ZONES` to `3` (the CDK setting `prodAutoRunnerZones`) and run `cdk diff`. The diff must only ADD subnets, route tables, NAT gateways and firewall endpoints in zones b and c. If any subnet of zone a is replaced or its block changes, stop: the test `T-759 AC 6` should have caught it.
2. The network firewall has `subnetChangeProtection` on in prod (`retainData`), so the deploy will probably be refused. Switch it off for this one change and back on straight after.
3. Deploy, then repeat the four network checks of [infra.md](infra.md) from a task in each new zone.
4. The fixed cost rises from about $375 to about $1,050 a month (estimates).

With one zone, an outage of that zone pauses automatic sending; nothing is sent wrongly, and attempts wait.

**Adding a hiring system** to the runner: add it at the END of `AUTO_VENDORS`. Its subnets take free blocks and nothing moves. A system put in the middle of the list moves the blocks of every system after it, and the pinned layout test fails.

## Notes

- `fixtureSoak.commit` must be the commit that is then deployed. Re-soak after any runner or adapter change.
- The JSON file is evidence, not enforcement. TODO(T-409): when `autoAvailable` for users other than the owner is built, it must read an ops DB flag (for example `auto.open_to_all`, written through `app_set_global_flag` and added to its allowlist then), set only after `gate.ts check` passes.

## The cap on attempts at once (T-759)

At most 25 runner attempts run at once on one hiring system. The cap is held in the database, not by the network: the table `auto_runner_slots` has 25 places a system, an attempt takes one in the same transaction that issues its token, and gives it back when its task is released. No free place means no token and no task.

- **At the cap an attempt waits.** It asks again every 30 seconds for up to 6 hours, holding nothing meanwhile, and each time checks the application, the person's setting and the kill switch again. It is not demoted and no press is asked for. The worker logs `auto.launch_waits_at_cap` once per waiting attempt. After 6 hours at the cap it ends as a launch that failed, which is the old behaviour; a system that stays at its cap that long needs a person to look.
- **A place frees itself** 15 minutes after it was taken (the attempt token's lifetime), so a worker that died holding one cannot lower the cap for good.
- **To see the places in use:** `SELECT vendor, count(*) FROM auto_runner_slots WHERE attempt_id IS NOT NULL AND held_until > now() GROUP BY vendor;`
- **To change the cap:** change `AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR` and add or remove places in a migration in the same pull request. A test fails while the two differ. The runner's subnets must hold the new number (infra test).
