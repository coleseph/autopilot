-- T-826: one last-seen mark per board and complete listing instead of one per job and refresh
-- (packages/db/src/last-seen.ts). NULL until a board's next complete listing; until then its jobs
-- keep the marks they have. A worker of the older release goes on marking jobs.
ALTER TABLE "company_boards" ADD COLUMN "listed_at" timestamp with time zone;
--> statement-breakpoint
GRANT SELECT ("listed_at") ON "company_boards" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."listed_at" IS 'class=S0 flags=';
--> statement-breakpoint
-- Three indexes no query reads, each written with every new and changed job. No release depends on
-- an index, so they go in one step.
--  * jobs_enrich_batch_id_idx: jobs_enrich_batch_idx has the same column for the rows that have one.
DROP INDEX "jobs_enrich_batch_id_idx";
--> statement-breakpoint
--  * jobs_dedupe_idx: duplicates are looked up by jobs_fingerprint_block_idx (T-307) and the jobs
--    without a fingerprint by jobs_roles_waiting_idx (T-824).
DROP INDEX "jobs_dedupe_idx";
--> statement-breakpoint
--  * jobs_title_recall_idx: recall reads jobs_title_recall_full_idx since T-713.
DROP INDEX "jobs_title_recall_idx";
