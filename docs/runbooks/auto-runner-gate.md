# Auto runner go-live gate (T-409)

The Auto lane stays off for everyone until `docs/security/auto-runner/gate-status.json` shows all three pieces of evidence. `pnpm exec tsx tools/auto-gate/gate.ts` prints what is missing and exits non-zero until the gate is met.

## 1. Fixture soak (100 consecutive clean runs)

Run `pnpm --filter @autopilot/runner soak 100`. It drives the real runner logic against the fake ATS fixtures (never a real employer) across fillable variants, challenge-before-click, challenge-after-click and refused-gate scenarios.

A run is clean when the outcome matches the scenario, challenge variants make zero page actions, and no submission was accepted that should not exist. Any wrong submit or failure resets the count to 0. Record the result in `fixtureSoak.consecutiveCleanRuns`.

The soak uses a dev-only serialization shim. The production container bundle is built with esbuild without name keeping, and is never run through tsx.

## 2. Supervised real runs (20 per hiring system)

cole runs 20 real applications per hiring system on his own account only, on jobs of his own choice. The runner's route for that system is opened to the owner alone with the T-959 switch (`app_set_send_route('<ats>', 'runner', 'owner', ...)`, steps in [zero-click-pilot.md](zero-click-pilot.md)); nothing else opens it. Only cole starts the pilot. A staff member watches each attempt and checks the confirmation page. Count only runs that ended correctly. Any wrong submit, unknown outcome or challenge mishandling resets `supervisedRuns.count` to 0 and needs a fix and a new design note.

The `auto_runner` flag no longer opens anything real: since T-959 it lets an attempt run against the local fixture hosts only (`allowFixtureHosts`, dev), and a live hiring system asks the T-959 switch.

## 3. Watchdog review

The watchdog (Opus) reviews the runner, launcher and gate code and records the date in `watchdogReviewOn`.

## Opening to others

Only when `gate.ts check` passes and the system's T-959 record is complete: record `openedForOthersOn`, then set that system's runner route to `everyone` with the T-959 switch. The switch refuses while the record is incomplete, and no flag, environment value or config key widens a route. The per-user kill switch and global kill switch stay available at all times (CO-8).

## Pilot order (T-759, ADR-0042)

The cloud runner sends first for Greenhouse, Lever and Ashby: `chooseSendRoute` (packages/core/src/policy/send-route.ts) picks the runner whenever its switch is open for the person, a paired extension or not, and the extension only where the runner may not send. With the switch closed, and no extension able to send, the application waits with the reason `runner_closed`; nobody is asked to install the extension to send. Do the steps in this order, and do not start one before the one above it is done:

1. **First deploy, with the task limit raised.** Check that the account's Fargate limit holds three times the cap with the other services (see Network size below) and ask AWS for more if it does not.
2. **The four network checks** of [infra.md](infra.md), from a runner task in the deployed environment.
3. **100 clean fixture runs** (section 1) on the commit that is deployed. Re-soak after any runner or adapter change.
4. **The T-959 switch for the owner only,** one hiring system at a time.
5. **20 watched runs per system** (section 2), on cole's own account and by cole's own choice of jobs. The pilot record holds minutes per attempt, image size and the checks met, without personal data; they give the cost per attempt and the share a server can finish.
6. **The reviewer's date** (section 3), after the runs.
7. **Only then the switch for others,** as under Opening to others, and for a system that opens to everyone, three zones first (Network size below).

### Bot checks the runner cannot load (ADR-0034, Security's ruling of 2027-01-01)

The runner's browser and firewall reach only the hiring system's own hosts and two asset domains. A bot check served from anywhere else (`www.google.com/recaptcha/`, hCaptcha, Cloudflare Turnstile) is blocked, and a blocked check can leave no trace on the page.

- **No watched run on any system before the blocked-check stop is on main and deployed.** With it, a request to a known check vendor that was blocked or failed makes the page unclassified: the runner stops, fills or clicks nothing more, and the application goes back to the person with the link and the prepared answers (`checkVendorOfUrl` in packages/ats-core, `blockedChecks` in apps/runner). Only the vendor's name is kept. It is asked when the page opens, after the fill, before the click permission is requested and again when it has arrived. After the click the report stays what the page showed: a send that was not confirmed is `failed`, and a confirmed one whose check was blocked late is `submitted` with a check named, which the pilot records as `check_mishandled`. Without it the runner could click a form whose check we blocked, and the pilot record would say the form had none.
- **A system's invisible-check switch (`passive_checks` on its T-959 row) stays `false` until its check can load as for any visitor.** That needs the hosts seen on that system's forms in the T-958 count added by exact name, per hiring system, never a wildcard, to the browser pin, the firewall and the DNS list alike; on `www.google.com` the browser allows only the path `/recaptcha/`. If the count shows a system needs a host we will not add, its switch stays `false`. The wiring that lets the runner pass such a form is its own item (T-1022) and is not built.

## Network size (T-759)

The runner has a network of its own in each environment. Its range was chosen on 2026-12-31, before the first production deploy, because changing the range later replaces the whole network (ADR-0042). The numbers are in `infra/src/constructs/runner-network.ts` (`RUNNER_NETWORK`, `RUNNER_NETWORK_CIDR`) and a test pins every block (`infra/test/runner-network-range.test.ts`).

| What                   | Value                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| Range                  | a /19 (8,192 addresses): dev `10.30.0.0/19`, prod `10.31.0.0/19`, staging `10.32.0.0/19`                   |
| Zones                  | blocks laid out for 3, **1 built** in dev, staging and the production pilot                                |
| Each hiring system     | a /24 in each zone: 251 task addresses, of which 240 may hold attempts                                     |
| Cap in use             | 25 attempts at once per hiring system: about **1,000 people** (held in the database, see the last section) |
| Most the network holds | 240 at once per hiring system in one zone: about **9,600 people**                                          |
| Room                   | 3 systems in 3 zones use 10 of the 32 /24 blocks; 7 more systems fit                                       |

**The count of people is an estimate, not a measurement.** It takes one attempt running at once for every 40 people: a person sends at most 5 a day, an attempt may take up to 12 minutes, and a day's sends bunch into a few hours. The pilot records minutes per attempt; put the measured figure in `RUNNER_ATTEMPTS_PER_USER_AT_ONCE` and in this table when it is known.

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
- The JSON file is evidence, not enforcement. What enforces is the T-959 switch: a live hiring system sends through the runner only where that system's runner route allows the person (`sendRouteAllows`), and the route goes past the owner only with a complete record.

## The cap on attempts at once (T-759)

At most 25 runner attempts run at once on one hiring system. The cap is held in the database, not by the network: the table `auto_runner_slots` has 25 places a system, an attempt takes one in the same transaction that issues its token, and gives it back when its task is released. No free place means no token and no task.

- **At the cap an attempt waits.** It asks again every 30 seconds for up to 6 hours, holding nothing meanwhile, and each time checks the application, the person's setting and the kill switch again. It is not demoted and no press is asked for. The worker logs `auto.launch_waits_at_cap` once per waiting attempt. After 6 hours at the cap it ends as a launch that failed, which is the old behaviour; a system that stays at its cap that long needs a person to look.
- **A place frees itself** 15 minutes after it was taken (the attempt token's lifetime), so a worker that died holding one cannot lower the cap for good.
- **To see the places in use:** `SELECT vendor, count(*) FROM auto_runner_slots WHERE attempt_id IS NOT NULL AND held_until > now() GROUP BY vendor;`
- **To change the cap:** change `AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR` and add or remove places in a migration in the same pull request. A test fails while the two differ. The runner's subnets must hold the new number (infra test).
