-- T-708 part 1 (docs/design/T-708.md sections 3, 4 and 11): the One-tap `approved` state, request
-- client keys on application events and a version on drafts. Expand only.
--
-- The two state CHECKs are swapped without a long lock (condition 11.5): the wider constraint is
-- added NOT VALID (no scan under the ACCESS EXCLUSIVE lock), validated under SHARE UPDATE EXCLUSIVE,
-- and only then the old one is dropped and the new one takes its name. The new set is a superset,
-- so every existing row passes.
ALTER TABLE "applications" ADD CONSTRAINT "applications_state_ck_t708" CHECK ("applications"."state" in ('discovered', 'matched', 'skipped', 'queued', 'drafting', 'drafted', 'awaiting_review', 'approved', 'auto_ready', 'manual_prep', 'needs_you', 'submitting', 'submitted', 'failed_retryable', 'failed_final', 'acknowledged', 'assessment', 'interview_requested', 'interviewing', 'rejected', 'offer', 'ghosted', 'withdrawn')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_state_ck_t708";
--> statement-breakpoint
ALTER TABLE "applications" DROP CONSTRAINT "applications_state_ck";
--> statement-breakpoint
ALTER TABLE "applications" RENAME CONSTRAINT "applications_state_ck_t708" TO "applications_state_ck";
--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_to_state_ck_t708" CHECK ("application_events"."to_state" in ('discovered', 'matched', 'skipped', 'queued', 'drafting', 'drafted', 'awaiting_review', 'approved', 'auto_ready', 'manual_prep', 'needs_you', 'submitting', 'submitted', 'failed_retryable', 'failed_final', 'acknowledged', 'assessment', 'interview_requested', 'interviewing', 'rejected', 'offer', 'ghosted', 'withdrawn')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "application_events" VALIDATE CONSTRAINT "application_events_to_state_ck_t708";
--> statement-breakpoint
ALTER TABLE "application_events" DROP CONSTRAINT "application_events_to_state_ck";
--> statement-breakpoint
ALTER TABLE "application_events" RENAME CONSTRAINT "application_events_to_state_ck_t708" TO "application_events_to_state_ck";
--> statement-breakpoint
-- The request's client key (a random UUID from the browser) on approve, skip and revise events.
-- A repeat with the same key is answered from the stored event and writes nothing (AC 2).
ALTER TABLE "application_events" ADD COLUMN "client_key" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX "application_events_client_key" ON "application_events" USING btree ("application_id","client_key") WHERE "application_events"."client_key" IS NOT NULL;
--> statement-breakpoint
COMMENT ON COLUMN "application_events"."client_key" IS 'class=S1 flags=';
--> statement-breakpoint
-- The fingerprint of the approval's inputs (SHA-256 over each input row's id and updated_at), so
-- a fill can tell that an input was changed or deleted after the approval (T-708 review).
ALTER TABLE "applications" ADD COLUMN "approval_inputs" bytea;
--> statement-breakpoint
COMMENT ON COLUMN "applications"."approval_inputs" IS 'class=S1 flags=H';
--> statement-breakpoint
-- An approval names the draft version it covers; an edit increments it (section 2.3).
ALTER TABLE "application_drafts" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "application_drafts" ADD COLUMN "edited_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "application_drafts" ADD COLUMN "last_client_key" uuid;
--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_version_ck" CHECK ("application_drafts"."version" >= 1);
--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."edited_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."last_client_key" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("client_key") ON "application_events" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("version", "edited_at", "last_client_key") ON "application_drafts" TO autopilot_analytics;
--> statement-breakpoint
-- T-706's closed-job sweep must also reach approved applications (condition 11.4).
DROP POLICY "applications_job_closure_select" ON "applications";
--> statement-breakpoint
CREATE POLICY "applications_job_closure_select" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.job_closure', true) = 'on'
         AND "state" IN ('discovered', 'matched', 'queued', 'drafting', 'drafted',
                         'awaiting_review', 'approved', 'auto_ready', 'manual_prep'));
