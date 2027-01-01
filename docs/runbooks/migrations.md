# Migrations and the schema checks

Migrations in `packages/db/migrations` are **hand-written** SQL (RLS policies, triggers and
functions cannot be generated). Two checks keep the TypeScript schema honest.

1. **Schema versus database** (`packages/db/src/schema-drift.int.test.ts`). Migrates a database from
   empty and compares every Drizzle table with it: table, column name, SQL type, nullability, and
   each declared index (name, uniqueness, columns). A migration that changes a column, or a schema
   edit with no migration, fails here.
2. **Snapshot chain** (`packages/db/src/snapshot-chain.test.ts`). `drizzle-kit generate` must find
   nothing to migrate. `migrations/meta` holds one baseline snapshot of the current Drizzle schema
   (the old per-migration snapshots were incomplete and collided, so `generate` could not run).

## When you change the schema

1. Edit `packages/db/src/schema/*` and write the migration by hand (next free number, expand and
   contract, journal `when` = now). Never edit a merged migration.
2. Run `node packages/db/scripts/refresh-snapshot.mjs` to rewrite the baseline snapshot.
3. Run `pnpm --filter @autopilot/db exec vitest run src/snapshot-chain.test.ts` and the
   integration test `src/schema-drift.int.test.ts` (needs `DATABASE_URL`, see
   `docs/runbooks/dev-environment.md`).

Do not use `drizzle-kit generate` to write a migration: its output would miss policies and
grants. Use it only through the scripts above.

**Racing schema changes.** There is one baseline snapshot, so two PRs that change the schema will conflict on it, like migration numbers. Whoever merges second re-merges main, then runs `refresh-snapshot.mjs` again (never hand-merge the JSON).

**Indexes on large tables.** A plain `CREATE INDEX` in a migration locks writes to the table while it builds. That is fine while a table is small (as with `jobs_board_idx` in `0056_t714_board_cadence`, before launch). Once a table such as `jobs` holds production volume, add the index in its own migration with `CREATE INDEX CONCURRENTLY`. That migration must not run inside a transaction, so it holds that one statement and no breakpoints, and it gets the same register and snapshot steps as above. A failed concurrent build leaves an `INVALID` index: drop it and run the migration again.

## Before removing the old lane policy (T-956 part 5)

Since T-956 part 4 every match run stores its placement under `lane-v2`. A run also scores and
places again the profile's open matches still stored under an older policy, up to 500 a run, also
when they fell out of recall (`staleLaneMatchJobs`). There is no separate batch job: the
`match.fanout` job starts the runs.

The old policy (`classifyLane` in `packages/core/src/policy/lane.ts` and `LanePolicyInputSchema` in
`packages/contracts/src/lanes.ts`) may be removed only when this count, run by an operator on the
production database, is 0. It counts open matches of profiles the fan-out may pick: not archived,
and the person active within the fan-out's 30 days.

```sql
SELECT count(*)
  FROM matches m
  JOIN jobs j ON j.id = m.job_id
  JOIN profiles p ON p.id = m.profile_id
  JOIN users u ON u.id = m.user_id
 WHERE m.status = 'scored' AND m.policy_version <> 'lane-v2'
   AND j.closed_at IS NULL AND p.archived_at IS NULL
   AND u.status = 'active' AND u.last_active_at >= now() - interval '30 days';
```

What the count does not cover, on purpose:

- A person inactive for over 30 days keeps old rows until they return; their next run places them
  again. The placer never reserves a row that is not `lane-v2`, and the queue's own "add" checks the
  form and the caps afresh, so an old row is shown with its old reason and nothing more.
- A profile gets a run only on an edit or when a new job in its target titles is enriched. A
  profile with neither keeps its old rows until one happens. If the count stays above 0 for that
  reason, an edit of the profile's preferences starts its run.
- A profile with more than 500 old rows needs more than one run.
