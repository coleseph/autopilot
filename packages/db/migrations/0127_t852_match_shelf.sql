-- T-852: keep a job for later, and bring a skipped one back for 30 days. Expand only: two nullable
-- columns on a user table that already has row security. Old code ignores both.
ALTER TABLE "matches" ADD COLUMN "saved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "skipped_at" timestamp with time zone;--> statement-breakpoint
-- No backfill: matches forces row security, so the migrate task would change no rows. A skip with
-- no time (older rows, or code still running during a rollout) is read as its last change.
COMMENT ON COLUMN "matches"."saved_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "matches"."skipped_at" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("saved_at", "skipped_at") ON "matches" TO autopilot_analytics;
