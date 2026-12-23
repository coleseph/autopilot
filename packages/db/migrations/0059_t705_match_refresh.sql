-- T-705 part 1 (docs/design/T-705.md section 3): match refresh bookkeeping. Expand-only: nullable
-- columns, no defaults, two partial indexes. No new table, so the existing user policies apply.
ALTER TABLE "profiles" ADD COLUMN "match_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "match_enqueued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "last_matched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_active_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "profiles_match_due_idx" ON "profiles" USING btree ("last_matched_at" NULLS FIRST) WHERE "archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_title_enriched_idx" ON "jobs" USING btree ("title_id", "enriched_at") WHERE "closed_at" IS NULL AND "enrich_status" = 'done';--> statement-breakpoint
GRANT SELECT ("match_requested_at", "match_enqueued_at", "last_matched_at") ON "profiles" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("last_active_at") ON "users" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "profiles"."match_requested_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "profiles"."match_enqueued_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "profiles"."last_matched_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "users"."last_active_at" IS 'class=S1 flags=';
