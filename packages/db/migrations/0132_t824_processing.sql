-- T-824: the queues of the steps after the crawl. Each index holds only the jobs that wait, so a
-- worker finds the next batch without reading the table. The predicates are the ones in
-- packages/db/src/processing-stages.ts; a test compares them.
CREATE INDEX "jobs_rules_waiting_idx" ON "jobs" USING btree ("last_seen_at" DESC NULLS LAST, "id") WHERE enrich_status = 'pending' AND content_hash IS NOT NULL AND enriched_hash IS DISTINCT FROM content_hash;
--> statement-breakpoint
CREATE INDEX "jobs_roles_waiting_idx" ON "jobs" USING btree ("first_seen_at", "id") WHERE dedupe_fingerprint IS NULL AND normalized_title IS NOT NULL AND description_text IS NOT NULL AND NOT (enrich_status = 'pending' AND content_hash IS NOT NULL AND enriched_hash IS DISTINCT FROM content_hash);
--> statement-breakpoint
-- The lease of a job whose text is at the embedding provider.
ALTER TABLE "jobs" ADD COLUMN "embed_claimed_at" timestamp with time zone;
--> statement-breakpoint
GRANT SELECT ("embed_claimed_at") ON "jobs" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."embed_claimed_at" IS 'class=S0 flags=';
