# Database hot paths (T-715)

Closes audit finding F-15. The numbers in the benchmark section are from a run on the dev box; the nightly job on a larger box is the budget that counts.

## What changed

| Read                                | Before                                                                | Now                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title recall (`titleCandidates`)    | single-column `jobs_title_idx`, then a sort of every job of the title | per-title top-N straight off `jobs_title_recall_full_idx (title_id, last_seen_at DESC NULLS LAST, id) WHERE closed_at IS NULL AND enrich_level = 'full'`, then a merge of the heads                                                                                                    |
| Queue list (`loadQueueCandidates`)  | correlated knockout subquery for up to 500 rows                       | window of 100 (`QUEUE_WINDOW`) cut in a CTE on `matches_queue_idx (user_id, profile_id, score DESC, job_id) WHERE status = 'scored' AND score IS NOT NULL`, then a `LEFT JOIN LATERAL` knockout aggregate on those 100 rows; optional keyset cursor `(fit, jobId)` for the next window |
| Outbox claim with a topic filter    | `outbox_pending_idx (available_at)` only                              | adds `outbox_claim_topic_idx (topic, available_at) WHERE status = 'pending'`                                                                                                                                                                                                           |
| `withUserTx` / `withSystemTx` setup | `SET LOCAL ROLE`, then `set_config` (two or three statements)         | one `SELECT set_config('role', ...), set_config('app.user_id', ...)` statement; role, scope and user are still transaction-local                                                                                                                                                       |

The ranker (`rankQueue`) now works on the best 100 matches by fit, not 500. Strength factors reorder inside that window; a profile with more than 100 above-threshold matches shows its best 100 first, and the `after` cursor reads the next window.

## Why not CREATE INDEX CONCURRENTLY

The roadmap asked for `CONCURRENTLY`. The drizzle migrator runs every migration inside a transaction, and Postgres refuses `CREATE INDEX CONCURRENTLY` there. Migration 0045 uses plain `CREATE INDEX IF NOT EXISTS`, which is safe before launch because the tables are small. After launch, build any further index on a large table by hand with `CREATE INDEX CONCURRENTLY` outside the migrator, then record an `IF NOT EXISTS` migration so every environment converges.

## Benchmark

```
DATABASE_URL=postgres://... pnpm --filter @autopilot/db bench
```

Seeds a throwaway database (default 500,000 jobs, 10,000 profiles, 200 scored matches per profile), runs title recall and the queue list as the profile's own user, prints p50 and p95, and exits non-zero when a p95 is over `BENCH_BUDGET_MS` (50). On the dev box, 500,000 jobs, 3,000 profiles, 200 matches each, 100 iterations: title recall p50 2.8 ms, p95 5.0 ms; queue list p50 4.0 ms, p95 7.6 ms (budget 50 ms). The 10,000-profile run needs a larger box (CO-5 stays open for that size). Tune with `BENCH_JOBS`, `BENCH_USERS`, `BENCH_MATCHES`, `BENCH_ITERATIONS`. `hot-paths.int.test.ts` asserts on every PR that each hot query touches its new index (via `pg_stat_user_indexes`), that setup is one statement, and that keyset windows page without gaps.

## halfvec for job embeddings: evaluation note

`job_embeddings.vector` is `vector(1024)` with an HNSW cosine index. pgvector's `halfvec` stores 2 bytes per dimension instead of 4, so the column and its index shrink by about half, and index builds and cache pressure drop with them. Published pgvector numbers show recall within a fraction of a percent at 1024 dimensions, but that is not measured on our data. Recommendation: do not switch now. Switch when the index no longer fits in memory on the database instance (watch `pg_relation_size('job_embeddings_vector_idx')` against instance RAM), and then by expand/contract: add a `halfvec(1024)` column and index, backfill, compare recall@50 against the full-precision column on the recall eval set (T-308), switch reads, drop the old column in a later release.
