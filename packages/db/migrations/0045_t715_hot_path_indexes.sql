-- T-715: partial composite indexes for the three hot reads (title recall, the ranked queue, the
-- outbox claim). Expand-only: nothing is dropped. The drizzle migrator runs a migration inside a
-- transaction, which rules out CREATE INDEX CONCURRENTLY; before first launch the tables are small
-- enough for a plain build. Once real data exists, ship further index changes through a separate
-- out-of-transaction step (docs/runbooks/db-indexes.md).

-- titleCandidates: open, enriched jobs for a title, newest first.
CREATE INDEX IF NOT EXISTS "jobs_title_recall_idx" ON "jobs" USING btree ("title_id", "last_seen_at" DESC NULLS LAST, "id") WHERE "closed_at" IS NULL AND "enrich_status" = 'done';--> statement-breakpoint

-- Queue list: scored matches for one profile, best fit first; job_id makes the order total so a
-- keyset cursor (score, job_id) is stable.
CREATE INDEX IF NOT EXISTS "matches_queue_idx" ON "matches" USING btree ("user_id", "profile_id", "score" DESC, "job_id") WHERE "status" = 'scored' AND "score" IS NOT NULL;--> statement-breakpoint

-- Outbox claim with a topic filter.
CREATE INDEX IF NOT EXISTS "outbox_claim_topic_idx" ON "outbox" USING btree ("topic", "available_at") WHERE "status" = 'pending';
