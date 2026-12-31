# Vector recall for matching (T-831)

Matching finds a person's jobs two ways: by the titles they target, and by the jobs whose text is nearest to their profile (the vector search, `recallJobs` in `packages/db/src/match-recall.ts`). This page is about the second: what it filters, what it was measured at, and what to do when it is slow or thin.

## What the search does

- **The filters are inside the search.** One scan of the vector index goes on until 200 jobs passed the filters (pgvector's iterative scan), with a lookup in `jobs` for each. Before T-831 the search took the 800 nearest of all open jobs and dropped the unsuitable ones afterwards, which left a fraction of the pool once most jobs were not fully enriched (finding F-58).
- **Filters:** the job is open, is its role's primary posting and not a copy, is not hidden by the automatic scam flag, has been read by the rules, and does not contradict the person's level band, work modes, excluded employers, country or places. Unknown data on a job never filters. The rules come from `recallFilterFor` in `packages/core/src/scoring/recall-filter.ts`; a test proves that it never leaves out a job the scoring would show.
- **Jobs with rule-based fields only take part.** Up to 100 of them a run are sent for the model's fields (`markRecalledForUpgrade`) and stay in the results meanwhile.
- **A small place is searched exactly as well.** When the person is limited to places that hold 1,000 jobs or fewer, the nearest 200 of those are ranked without the index and added, so a town's jobs are never missed.
- **Employment type** is not a filter yet: jobs do not record one. It arrives with T-830 (the job's side) and T-869 (the person's setting), as one more field of `RecallFilter` and one line in `eligible`.

## Needs

- pgvector 0.8.0 or later (`hnsw.iterative_scan`). Migration 0137 updates the extension and stops if it is older.
- The index `job_embeddings_vector_ef200_idx` (`m = 16`, `ef_construction = 200`). With the default `ef_construction` of 64 the same search stays at 0.945 recall however wide it looks.

## Recorded run, 500,000 jobs

2026-12-31, session machine (4 cores, 15 GB, Postgres 16 with pgvector 0.8.1, `shared_buffers` 5 GB). 500,000 open jobs with 1,024-dimension vectors in 200 clusters: 15% fully enriched, one job in twelve a second posting of another job's role, five countries, fifty states. Twenty profiles, four of each kind; each search run five times after one warm-up; recall is against an exact search with the same filters.

| Kind of profile                        | Jobs the filter allows | Recall at 200 | p95     |
| -------------------------------------- | ---------------------- | ------------- | ------- |
| No limits                              | 458,334                | 0.999         | 21.9 ms |
| Mid to senior                          | 458,334                | 0.999         | 20.7 ms |
| Remote or hybrid, senior, in the US    | 166,628                | 0.999         | 27.4 ms |
| On site, junior, in the US             | 91,688                 | 0.999         | 31.5 ms |
| On site or hybrid, in the US or Canada | 275,041                | 1.000         | 42.4 ms |

All 100 timed searches: p50 18.2 ms, p95 29.8 ms (budget 50 ms, T-308 AC 1). 84% of the results were jobs with rule-based fields only. No two results of a profile were the same role. A profile limited to the one small town got every job there. Loading the data took about 4 minutes and building the index about 4.5 minutes (`maintenance_work_mem` 2 GB), so the run fits a session machine.

Three runs of the benchmark that day gave p95 over all searches of 23.0, 29.8 and 34.3 ms, and a single kind once reached 51.6 ms: the figures move by that much between runs on this machine.

### The known limit: a filter that leaves very few jobs

A person who works on site or hybrid only, will not move, and names three of fifty states is left with under 2% of the jobs: too many to rank exactly (21,000 in those states) and too few for the index. The search visits 20,000 index entries (`RECALL_MAX_SCAN`), returns what it found, and in the recorded run that was 64% of the exact answer in 174 ms at worst. Title recall is not affected and still brings up to 300 jobs for such a person. Matching runs in the background, so the time is no harm; the thinner answer is. A place key stored beside the vector, or an index per state, would close it if real profiles turn out to be this narrow. The same holds for a person who names one large metro area (more than 1,000 jobs there, a few percent of all jobs) and works on site or hybrid only. That is an ordinary profile, not a rare one, and it has not been measured on its own yet: a follow-up item is to add it to the benchmark and close the gap.

The same shows in a sparse set-up: when fewer than 200 allowed jobs lie near a profile, the far end of the list is approximate (0.89 recall for one kind when the benchmark had 500 jobs a cluster instead of 2,500). The benchmark therefore keeps 2,500 jobs a cluster at every size.

## Running it

```sh
BENCH_MATCH_JOBS=500000 BENCH_MATCH_OUT=/tmp/match-recall.json DATABASE_URL=... \
  pnpm exec vitest run --project integration packages/db/src/match-recall.bench.int.test.ts
```

It needs about 8 GB of disk and `shared_buffers` of 4 GB or more for the timings to mean anything. The nightly load job runs it at 100,000 jobs with a wider time budget, because the runner's database has the image's small buffer; the 50 ms budget is judged on the recorded run above. Record a new run here when the index, the filters or the constants in `match-recall.ts` change.

## When it is slow or thin

- **Slow for everyone:** check that the plan uses `job_embeddings_vector_ef200_idx` (`EXPLAIN` inside a transaction that sets what `pinned` sets). The search fixes its plan because the planner at times reads every vector instead, which takes about a second.
- **Slow for one person:** their filter leaves few jobs (see the limit above). The time is bounded by `RECALL_MAX_SCAN`, at most of a second.
- **Few results for one person:** the same, or their place holds more than 1,000 jobs and under about 5% of all jobs.
- **After a bulk load:** the index is kept up by inserts, but its quality is that of its build settings. A rebuild on a table of production size is its own migration with `CREATE INDEX CONCURRENTLY` (docs/runbooks/migrations.md).
