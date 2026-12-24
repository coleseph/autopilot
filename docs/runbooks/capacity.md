# Capacity baseline (T-729)

One command measures the hot paths and prints this table:

```
DATABASE_URL=postgres://... pnpm load
```

It creates a throwaway database, seeds the hot-path dataset (`LOAD_JOBS`, `LOAD_USERS`, `LOAD_MATCHES`), boots the real API process in-process with the fake identity provider (no real service is reachable), signs in `LOAD_ACTIVE` seeded users over HTTP, drives each hot route at `RATE_PER_USER` requests per second per user for `DURATION_S` seconds, judges every route against its budget in `apps/api/load/budgets.ts`, measures outbox claim throughput, and drops the database. It exits 1 when a budget or error rate is exceeded. `pnpm load:remote` runs the same measurement against an API that is already running (`BASE_URL`, `SESSION_COOKIE`, `PROFILE_ID`).

Why steady load and not a flat-out hammer: every route has a per-user rate limit (300 requests a minute for the routes below), so one connection per user at 4 requests a second models real users and keeps the limiter in force. Scale the test with more users, never a higher rate. `/v1/auth/me` is not in the table: its contract allows 10 requests a minute per user.

## First measured run

Dev box (shared sandbox: 4 shared cores running Postgres, the API, the load generator and the seeder at once, so these numbers are pessimistic). 500,000 jobs, 2,000 profiles with 200 scored matches each, 20 signed-in users at 4 requests per second, 20 seconds per route.

| Route                               | Requests | Non-2xx | p50 ms | p95 ms | Budget p95 ms |
| ----------------------------------- | -------- | ------- | ------ | ------ | ------------- |
| `GET /v1/profiles/:profileId/queue` | 1,600    | 0       | 22     | 73     | 150           |
| `GET /v1/needs-you`                 | 1,600    | 0       | 7      | 26     | 100           |
| `GET /v1/interviews`                | 1,600    | 0       | 6      | 20     | 100           |
| `GET /v1/profiles`                  | 1,600    | 0       | 10     | 31     | 100           |

The driver (`apps/api/load/measure.ts`) is a small open-loop client on Node's fetch, with exact nearest-rank percentiles. Worker side: one connection leases 50,000 pending outbox rows in 7.6 s, about 6,500 rows per second in batches of 50 (the dispatcher's database cost; handler work comes on top).

The database-only benchmark (`pnpm --filter @autopilot/db bench`, docs/runbooks/db-hot-paths.md) measures the same queue read at p95 under 10 ms; the rest of the route's time is the API (session lookup, a handful of queries in one transaction, JSON). The queue list is the heaviest route and costs about three times the others.

## What the numbers say

- One API process held 80 requests a second across four routes with the heaviest p95 at 73 ms while sharing four cores with its own database and load generator. This run did not push to saturation (that is a different test: raise `LOAD_ACTIVE` until a p95 breaks), so it gives no users-per-task figure yet. Do not size production from it; run the saturation sweep on a dedicated box first.
- Postgres connections: one API process used the default `DB_POOL_MAX` of 10 and its pool did not visibly queue at this rate (the `db.pool.wait` histogram now measures this: check its p95 and its `timeout` count before relying on it). Keep `tasks x DB_POOL_MAX` well under the instance's `max_connections` and check the real figure on the deployed instance before setting task counts.
- Outbox claim is not the bottleneck: 6,500 rows a second per connection is orders of magnitude over the expected send and workflow volume. Add a second drainer only when `outbox.pending_age` alarms, not for throughput.

## Not yet measured (follow-ups)

- Match runs per worker hour and enrichment replay need the worker composition (T-701 part 1b, merged) plus a fixture model gateway; they are not in this first harness. Add them to `apps/api/load/harness.ts` or a worker harness beside it.
- The dedicated-box numbers (the 10,000-profile size) and a read-replica or vector-store split threshold need a larger machine; run `pnpm load` there with `LOAD_JOBS=500000 LOAD_USERS=10000` and replace the table above.
- Infra: there is no API service construct yet (T-702), so pool size and task count have no infra constant to tune. When it lands, set `DB_POOL_MAX` and the autoscaling target (CPU 60%, or 150 requests a second per task) from this sheet and cite the run that justified them here.
- The nightly job (`.github/workflows/nightly-load.yml`) runs the database benchmark and `pnpm load` at 200,000 jobs and fails on a budget breach (T-729 AC 2, T-715 AC 1). It has not run yet: check its first scheduled or manual run before trusting it, and raise the sizes when a larger runner is available.

## Budgets

Budgets live in `apps/api/load/budgets.ts` and are checked by the harness and by `budgets.test.ts` (every route needs a result; an unknown result fails). Tighten them from a run on a dedicated box; do not loosen one without a note here saying which run justified it.
