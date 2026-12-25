# Mutation testing (T-816)

StrykerJS mutates the invariant carriers listed in `tools/mutation/modules.ts` and runs only the tests that guard each one.

- Run locally: `pnpm mutation <module...>`. `--check-only` re-checks the last reports, and `--record` raises floors (it never lowers one).
- `tools/mutation/floors.json` holds each module's score floor. `tools/mutation/survivors.json` gives a reason for every mutant that survives; a survivor without an entry fails, and so does an entry no mutant matches.
- On a pull request, CI runs only the modules whose source or tests changed (`run.ts --changed`). A change under `tools/mutation/` runs all of them. The nightly run covers every module.

## The floor ratchet

On pull requests, `run.ts --ratchet <base>` fails when a floor is lowered or removed, or when a survivor is added while that module's mutated source is unchanged (so a test-only change cannot weaken the guard).

The label `mutation-floor-override` waives the ratchet. **Apply it only with the watchdog's written say-so on the pull request**, naming the module and the reason, for example a refactor that moves code out of a carrier. Anyone who can label can set it, so the watchdog's review checks that the label and its reason match. The test lock still holds any lowered floor until the watchdog posts `Test changes: approved`.
