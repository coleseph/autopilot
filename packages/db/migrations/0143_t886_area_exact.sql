-- T-886: matching finds as many jobs in one big city as anywhere.
--
-- A person limited to one metro area or a few states is left with a few percent of the jobs: too
-- few for the vector index to find 200 near them, and until now too many to rank one by one, because
-- a 1,024-number vector is stored out of line and costs several page reads a job. This adds the same
-- vector at half precision inside the row (2 KB, STORAGE PLAIN: never compressed or moved out), which
-- the database fills itself, so no writer changes and the two can never differ. The search ranks an
-- area's jobs on it exactly (packages/db/src/match-recall.ts, docs/runbooks/match-recall.md).
--
-- Adding a stored generated column rewrites the table and rebuilds its indexes under a lock, the
-- vector index included (about 5 minutes at 500,000 jobs with maintenance_work_mem of 2 GB, far
-- longer with the default). The table is small before launch. Once it holds production volume,
-- a change like this is a plain column filled in batches, in migrations of its own
-- (docs/runbooks/migrations.md).
--
-- Expand only: the release before this one never names the column, and its writes still fill it.
ALTER TABLE "job_embeddings" ADD COLUMN "half" halfvec(1024) STORAGE PLAIN GENERATED ALWAYS AS (("vector")::halfvec(1024)) STORED;--> statement-breakpoint
COMMENT ON COLUMN "job_embeddings"."half" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("half") ON "job_embeddings" TO autopilot_analytics;
