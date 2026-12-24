# Coverage gate (T-808)

CI measures line and branch coverage with `@vitest/coverage-v8` for the `unit` and `integration`
projects, merges them (a line or branch arm counts when either run covered it) and the `coverage`
job enforces four rules through `tools/ci/coverage.ts`. The table is in the job summary.

1. **Package floors** (`tools/ci/coverage-floors.json`, `packages`): each `apps/*` and `packages/*`
   package must be at or above its floor for lines and branches. A package with source and no floor
   fails. Floors were set at the measured value rounded down.
2. **Ratchet**: a PR may raise a floor and never lower or remove one. To lower one on purpose, add the
   `coverage-floor-override` label and re-run the `coverage` job; say why in the PR.
3. **Invariant carriers** (`carriers`, doc 09 section 1): 90% lines and 80% branches, or an entry in
   `carrierExceptions` with an end date and a reason. An expired exception fails. `infra` is CDK and is
   not measured here; its own tests gate it.
4. **Changed lines**: at least 80% of the added, coverable lines in `apps/*/src` and `packages/*/src`.
   Lines the instrumenter does not count (types, comments) are ignored.

Run it locally: `pnpm test:coverage`, `pnpm test:integration:coverage` (needs `DATABASE_URL`), then
`pnpm ci:coverage --dir coverage --base origin/main`. Browser (`e2e`) and system tests are not in the
numbers; T-809 puts them under the merge gate.

Raise a floor in the same PR that adds tests: run the two commands, read the table, and set the floor
to the new value rounded down.

## packages/app-client (T-904)

`pnpm test:coverage` runs the `app-client` vitest project next to `unit`, so its tests count in the
merged report. The package has a floor of its own, and its shipped logic (`files`, `outcome`,
`run`, `step-up`, `trace`) is listed as carriers at 90% lines and 80% branches. The `src/testing`
helpers are not carriers: most of their uncovered branches are the failure arms that only fire when
a transport breaks the contract, which the planted transports reach in part.
