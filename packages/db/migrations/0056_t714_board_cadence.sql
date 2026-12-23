-- T-714 §3 and §4: adaptive board cadence, conditional requests and detail only on change.
-- Expand-only. Every new column is nullable or has a default that means "as before": a board starts
-- hourly (refresh_interval_s 3600), with no due time (due_at NULL keeps the existing backoff rule
-- on last_checked_at), no stored listing and no sweep yet, so the first refresh after this
-- migration fetches every detail once and records the hashes. Global, system-owned tables (S0):
-- no RLS change; the worker's existing table grants cover the new columns.
ALTER TABLE "company_boards" ADD COLUMN "refresh_interval_s" integer DEFAULT 3600 NOT NULL;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_refresh_interval_range"
  CHECK ("refresh_interval_s" BETWEEN 3600 AND 86400);
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "due_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "listing_hash" text;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "last_changed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "last_modified" text;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "detail_refreshed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "detail_sweep_seq" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "listing_hash" text;
--> statement-breakpoint
-- Per-board reads (listing hashes, the closure check, closure-pending at claim) had no index on
-- board_id. Plain CREATE INDEX: jobs is still small; a large table would need CONCURRENTLY.
CREATE INDEX "jobs_board_idx" ON "jobs" USING btree ("board_id");
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."refresh_interval_s" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."due_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."listing_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."last_changed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."last_modified" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."detail_refreshed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."detail_sweep_seq" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."listing_hash" IS 'class=S0 flags=';
--> statement-breakpoint
GRANT SELECT ("refresh_interval_s", "due_at", "listing_hash", "last_changed_at", "last_modified", "detail_refreshed_at", "detail_sweep_seq") ON "company_boards" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("listing_hash") ON "jobs" TO autopilot_analytics;
