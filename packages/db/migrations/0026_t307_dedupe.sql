-- T-307: dedupe, freshness and ghost-risk. Expand-only; all columns are global S0 job metadata.
ALTER TABLE "jobs" ADD COLUMN "duplicate_of" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "repost_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "ghost_reasons" text[];--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_duplicate_of_jobs_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_duplicate_not_self_ck" CHECK ("jobs"."duplicate_of" is null or "jobs"."duplicate_of" <> "jobs"."id");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_ghost_score_ck" CHECK ("jobs"."ghost_score" is null or ("jobs"."ghost_score" >= 0 and "jobs"."ghost_score" <= 1));--> statement-breakpoint
CREATE INDEX "jobs_duplicate_of_idx" ON "jobs" USING btree ("duplicate_of") WHERE "jobs"."duplicate_of" is not null;--> statement-breakpoint
CREATE INDEX "jobs_fingerprint_block_idx" ON "jobs" USING btree (left("dedupe_fingerprint", 16));--> statement-breakpoint
COMMENT ON COLUMN "jobs"."duplicate_of" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."repost_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."ghost_reasons" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("duplicate_of", "repost_count", "ghost_reasons") ON "jobs" TO autopilot_analytics;
