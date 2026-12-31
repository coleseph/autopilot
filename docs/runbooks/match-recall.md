# Vector recall for matching (T-831, T-886)

Matching finds a person's jobs two ways: by the titles they target, and by the jobs whose text is nearest to their profile (the vector search, `recallJobs` in `packages/db/src/match-recall.ts`). This page is about the second: what it filters, what it was measured at, and what to do when it is slow or thin.

## What the search does

- **The filters are inside the search.** One scan of the vector index goes on until 200 jobs passed the filters (pgvector's iterative scan), with a lookup in `jobs` for each. Before T-831 the search took the 800 nearest of all open jobs and dropped the unsuitable ones afterwards, which left a fraction of the pool once most jobs were not fully enriched (finding F-58).
- **Filters:** the job is open, is its role's primary posting and not a copy, is not hidden by the automatic scam flag, has been read by the rules, and does not contradict the person's level band, work modes, excluded employers, country or places. Unknown data on a job never filters. The rules come from `recallFilterFor` in `packages/core/src/scoring/recall-filter.ts`; a test proves that it never leaves out a job the scoring would show.
- **Jobs with rule-based fields only take part.** Up to 100 of them a run are sent for the model's fields (`markRecalledForUpgrade`) and stay in the results meanwhile.
- **A person's own area is searched exactly as well (T-886).** When the person is limited to places (a city, a radius around it, states) that together hold 50,000 located jobs or fewer (`LOCAL_EXACT_MAX`), every job there is compared with the profile and the nearest 200 that pass the other filters are added. A town's jobs are never missed, and neither are a big city's. The comparison reads a copy of the vector at half precision that lies inside the row (`job_embeddings.half`, filled by the database); it orders the nearest 200 as the full vector does.
- **Beside that, the index is asked only for what lies outside the area** and still passes: remote jobs and jobs with no known place. The nearest 800 of all jobs are looked at once; when 64 or more of them are such jobs the full scan runs for them, otherwise those found are the answer (`OUTSIDE_DENSE_MIN`). A person who wants mostly remote work and names one city depends on this part: remote jobs come only from it, and when fewer than 64 of the nearest 800 jobs are remote ones they can have, they get those and no more. The similarity of a job found by the exact search comes from the half-precision vector and differs from the full-precision one by about a thousandth, so compare similarities across the two parts only that closely.
- **Employment type** is not a filter yet: jobs do not record one. It arrives with T-830 (the job's side) and T-869 (the person's setting), as one more field of `RecallFilter` and one line in `eligible`.

## Needs

- pgvector 0.8.0 or later (`hnsw.iterative_scan`). Migration 0137 updates the extension and stops if it is older.
- The index `job_embeddings_vector_ef200_idx` (`m = 16`, `ef_construction = 200`). With the default `ef_construction` of 64 the same search stays at 0.945 recall however wide it looks.
- The column `job_embeddings.half` (migration `t886_area_exact`): `halfvec(1024)`, generated from `vector`, stored in the row and never compressed (`STORAGE PLAIN`). No code writes it.
- `jit` off for these queries; the search sets it for its own statements and puts it back. Left on, Postgres compiles a search with a country or place filter before running it, which takes 40 ms for a search of 20.

## Recorded run, 500,000 jobs

2026-12-31, session machine (4 cores, 15 GB, Postgres 16 with pgvector 0.8.1, `shared_buffers` 5 GB). 500,000 open jobs with 1,024-dimension vectors in 200 clusters: 15% fully enriched, one job in twelve a second posting of another job's role, five countries, fifty states, one small town and one large city that holds a job in forty (12,500, a tenth of them in a suburb across the state line). Four profiles of each kind; each search run five times after one warm-up; recall is against an exact search on the full vectors with the same filters. The tables are vacuumed after the load.

| Kind of profile                                      | Jobs the filter allows | Recall at 200 | p50      | p95      |
| ---------------------------------------------------- | ---------------------- | ------------- | -------- | -------- |
| No limits                                            | 458,334                | 0.999         | 16.7 ms  | 22.2 ms  |
| Mid to senior                                        | 458,334                | 1.000         | 15.7 ms  | 19.6 ms  |
| Remote or hybrid, senior, in the US                  | 166,628                | 0.996         | 21.4 ms  | 23.7 ms  |
| On site, junior, in the US                           | 91,688                 | 1.000         | 26.4 ms  | 33.5 ms  |
| On site or hybrid, in the US or Canada               | 275,041                | 1.000         | 18.2 ms  | 24.4 ms  |
| On site or hybrid, three states, no relocation       | 10,834                 | 1.000         | 120.1 ms | 128.6 ms |
| On site or hybrid, within 25 miles of one large city | 12,500                 | 1.000         | 100.8 ms | 144.8 ms |

The first five kinds, 100 timed searches: p50 19.6 ms, p95 29.1 ms (budget 50 ms, T-308 AC 1). The two narrow kinds (T-886): budget 200 ms. With 20 timed searches a kind, a kind's p95 is its slowest search. 85% of the results were jobs with rule-based fields only. No two results of a profile were the same role. A profile limited to the one small town got every job there. Loading the data took about 4 minutes and building the index about 5.5 minutes (`maintenance_work_mem` 2 GB, which the graph outgrows at 450,000 vectors), so the run fits a session machine.

Before T-886 the two narrow kinds reached a recall of 0.57 to 0.72 in 145 to 250 ms on the same machine, because the index scan ran to its limit of 20,000 entries. The same day, before `jit` was turned off inside the search, the two kinds with a country filter took 56 to 73 ms at the median on this machine (the overall p95 was 65 to 89 ms in three runs) and 27 to 31 ms in the run T-831 recorded: whether Postgres compiled those queries depended on the plan's estimated cost, which moves with the statistics.

### How the index does as the filter narrows

The same day, on the same data, with the exact search left out (`areaExactMax: 0`): on site or hybrid only in a growing number of states.

| Jobs the filter allows | Share of all jobs | Recall at 200, index alone | Time, index alone | Time with the exact search |
| ---------------------- | ----------------- | -------------------------- | ----------------- | -------------------------- |
| 12,500 (the city)      | 2.5%              | 0.67                       | 173 ms            | 85 ms                      |
| 15,000 (3 states)      | 3%                | 0.72                       | 145 ms            | about 125 ms               |
| 29,167 (6 states)      | 6%                | 0.91                       | 97 ms             | about 215 ms               |
| 42,501 (10 states)     | 8.5%              | 0.995                      | 64 ms             | about 290 ms               |
| 63,334 (15 states)     | 13%               | 0.998                      | 39 ms             | not run: over the limit    |

With the exact search the recall was 1.000 in every row it ran for. The three times marked "about" were measured before `jit` was turned off for the index part and are given less the 45 ms that cost. So the index is enough once the whole filter allows about 8% of the open jobs, and `LOCAL_EXACT_MAX` of 50,000 located jobs (ten states here: 47,500 located, of which 42,501 pass the work mode) covers what lies below that at this size.

### The limit that is left

What decides whether the index is enough is the share of jobs the whole filter allows, not the size of the area. A person whose areas hold more than 50,000 located jobs and whose other filters cut that to under about 8% of all open jobs still gets the thin answer of the index alone: for example on site and junior only in twenty states. Not measured on its own; title recall is not affected. The exact search is bounded by one pass over the area's vectors, so raising `LOCAL_EXACT_MAX` costs time only: about 5 microseconds a located job. Raise it, and record a run here, when the number of open jobs grows well past 500,000, because 8% of the open jobs then is more than 50,000.

The same shows in a sparse set-up: when fewer than 200 allowed jobs lie near a profile, the far end of the list is approximate (0.89 recall for one kind when the benchmark had 500 jobs a cluster instead of 2,500). The benchmark therefore keeps 2,500 jobs a cluster at every size.

Not measured: real vectors instead of synthetic ones. Half precision ordered the nearest 200 of the city's 12,500 exactly as full precision did here (200 of 200); the benchmark's recall of 1.000 for the narrow kinds is against full precision too.

### What T-886 cost, and what was measured beside it

The block named two ways: a place key stored beside the vector, or an index per state. Both were measured at 500,000 jobs, and a third was chosen.

|                                                           | Half-precision copy in the row (chosen)                                   | Side table keyed by place, rows in place order                                                         | A vector index per state                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| One city, 12,500 jobs, exact ranking with the job filters | 70 ms                                                                     | 42 ms                                                                                                  | does not serve a city inside a large state              |
| Three states                                              | 85 ms                                                                     | about 67 ms (from 3.2 microseconds a job)                                                              | 30 ms, 200 of 200                                       |
| A radius around a city                                    | yes, through `job_locations`                                              | no: the key is state and city, a radius crosses both                                                   | no                                                      |
| Extra storage at 500,000 jobs                             | 1.3 GB (each row held a pointer to its vector and now holds 2 KB as well) | 663 MB for the 250,000 located US jobs                                                                 | about 2 GB (98 MB for 12,500 jobs)                      |
| Build                                                     | none of its own; the migration rewrites the table                         | a second table to fill                                                                                 | about 5 minutes more (14 s for three states)            |
| A crawl's write                                           | unchanged in time; 15% more write-ahead log                               | a second row a place, written where the vector and where the place is written, and kept in place order | a second graph insert for every vector, about 5 ms each |
| New code that writes                                      | none: the database fills the column                                       | two write paths and a clean-up                                                                         | a place on the vector row, one row a place              |

- **Sizes before and after:** `job_embeddings` with its indexes 6.6 GB before, 7.9 GB after; the vector index 3.9 GB, unchanged.
- **Build time:** the vector index builds in about 5.5 minutes, as before. The migration adds a stored generated column, which rewrites the table and rebuilds its indexes under a lock: with the vector index dropped first and built again after, the rebuild is those 5.5 minutes; left in place with the default `maintenance_work_mem` it had not finished after 10 minutes and was stopped. The table is small before launch. At production volume a change like this is a plain column filled in batches (docs/runbooks/migrations.md).
- **A crawl's writes:** 2,000 new vectors took 10.0 and 10.4 s with the column and 9.9 and 10.4 s without (5 ms each; the graph insert is the cost), and wrote 22 MB of log against 19 MB. 2,000 changed vectors: 10.4 s and 26 MB against 10.2 to 10.4 s and 22 to 23 MB.
- **Memory:** an index scan reads the table row of every candidate it visits, and those rows now hold 2 KB each. With `shared_buffers` of 5 GB the first five kinds kept their times (table above).

## Running it

```sh
BENCH_MATCH_JOBS=500000 BENCH_MATCH_OUT=/tmp/match-recall.json DATABASE_URL=... \
  pnpm exec vitest run --project integration packages/db/src/match-recall.bench.int.test.ts
```

It needs about 10 GB of disk and `shared_buffers` of 4 GB or more for the timings to mean anything. The nightly load job runs it at 100,000 jobs, the two narrow kinds included, with a wider time budget (200 ms, and four times that for the narrow kinds), because the runner's database has the image's small buffer; the 50 ms and 200 ms budgets are judged on the recorded run above. `BENCH_MATCH_KEEP=1` leaves the database in place for measurements by hand and writes its name to `$BENCH_MATCH_OUT.db`; drop it afterwards. Record a new run here when the index, the filters or the constants in `match-recall.ts` change.

## When it is slow or thin

- **Slow for everyone:** check that the plan uses `job_embeddings_vector_ef200_idx` (`EXPLAIN` inside a transaction that sets what `pinned` sets). The search fixes its plan because the planner at times reads every vector instead, which takes about a second. Check also that `jit` is off inside the search: with it on, searches with a country filter take 60 ms instead of 20.
- **Slow for one person who names places:** the exact search costs about 5 microseconds for each located job of their areas (85 ms for 12,500, about 340 ms for 47,500). When the other filters leave fewer than 200 of the nearest 1,000, it runs a second time with the filters first, which took 0.7 seconds for ten states and junior on-site jobs only. Matching runs in the background, so that is no harm.
- **Slow for one person who names no place:** their other filters leave few jobs. The time is bounded by `RECALL_MAX_SCAN`, at most of a second.
- **Few results for one person:** their areas hold more than 50,000 located jobs and their other filters leave under about 8% of all open jobs (see the limit above).
- **After a bulk load:** the index is kept up by inserts, but its quality is that of its build settings. A rebuild on a table of production size is its own migration with `CREATE INDEX CONCURRENTLY` (docs/runbooks/migrations.md).
