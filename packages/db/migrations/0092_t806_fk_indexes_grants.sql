-- T-806 (F-30): indexes for the foreign keys that sit on a delete or lookup path. A foreign key with no
-- index that starts with its columns forces a scan of the child table every time a parent row is
-- deleted (account deletion, job purge, file purge) and on every per-parent lookup. Expand-only:
-- nothing is dropped. The migrator runs a migration inside a transaction, which rules out
-- CREATE INDEX CONCURRENTLY (same as 0045); the tables are small before launch.
-- The catalog test in src/fk-indexes.int.test.ts fails on any new unindexed foreign key that is not listed there with a reason.

CREATE INDEX IF NOT EXISTS "profile_resume_variants_profile_id_idx" ON "profile_resume_variants" USING btree ("profile_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "experience_facts_source_import_id_idx" ON "experience_facts" USING btree ("source_import_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "experience_items_source_file_id_idx" ON "experience_items" USING btree ("source_file_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "experience_items_source_import_id_idx" ON "experience_items" USING btree ("source_import_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "projects_source_import_id_idx" ON "projects" USING btree ("source_import_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "skills_source_import_id_idx" ON "skills" USING btree ("source_import_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "companies_added_by_user_id_idx" ON "companies" USING btree ("added_by_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_enrich_batch_id_idx" ON "jobs" USING btree ("enrich_batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "saved_links_resolved_job_id_idx" ON "saved_links" USING btree ("resolved_job_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "matches_job_id_idx" ON "matches" USING btree ("job_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "application_snapshots_cover_artifact_id_idx" ON "application_snapshots" USING btree ("cover_artifact_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "application_snapshots_resume_artifact_id_idx" ON "application_snapshots" USING btree ("resume_artifact_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_match_id_idx" ON "applications" USING btree ("match_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_profile_id_idx" ON "applications" USING btree ("profile_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artifacts_file_id_idx" ON "artifacts" USING btree ("file_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attempt_traces_application_id_idx" ON "attempt_traces" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attempt_traces_trace_file_id_idx" ON "attempt_traces" USING btree ("trace_file_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "needs_you_items_application_id_idx" ON "needs_you_items" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "needs_you_items_user_id_idx" ON "needs_you_items" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "undo_log_email_event_id_idx" ON "undo_log" USING btree ("email_event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outcome_facts_application_id_idx" ON "outcome_facts" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outcome_facts_profile_id_idx" ON "outcome_facts" USING btree ("profile_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outcome_facts_resume_variant_id_idx" ON "outcome_facts" USING btree ("resume_variant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contacts_company_id_idx" ON "contacts" USING btree ("company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contacts_job_id_idx" ON "contacts" USING btree ("job_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "interview_items_application_id_idx" ON "interview_items" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "interview_items_email_event_id_idx" ON "interview_items" USING btree ("email_event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_drafts_action_id_idx" ON "outbound_drafts" USING btree ("action_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "practice_sessions_audio_file_id_idx" ON "practice_sessions" USING btree ("audio_file_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "practice_sessions_prep_pack_id_idx" ON "practice_sessions" USING btree ("prep_pack_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prep_packs_application_id_idx" ON "prep_packs" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prep_packs_interview_item_id_idx" ON "prep_packs" USING btree ("interview_item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "story_bank_item_id_idx" ON "story_bank" USING btree ("item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_jobs_file_id_idx" ON "export_jobs" USING btree ("file_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "resume_imports_file_id_idx" ON "resume_imports" USING btree ("file_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "practice_schedule_last_session_id_idx" ON "practice_schedule" USING btree ("last_session_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auto_attempts_user_id_idx" ON "auto_attempts" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_crawls_company_id_idx" ON "outreach_crawls" USING btree ("company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "llm_spend_days_user_id_idx" ON "llm_spend_days" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "llm_reservations_user_id_idx" ON "llm_reservations" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_fingerprints_source_id_idx" ON "email_fingerprints" USING btree ("source_id");
--> statement-breakpoint

-- T-806 (F-31): worker and privacy logins get a statement timeout. The longest scheduled job may
-- run 30 minutes (packages/contracts/src/schedule.ts), but it does its work in many short
-- statements (batched purges, per-user steps); no single statement should run past ten minutes, and
-- a runaway one would otherwise hold locks until the job's own timeout. Account deletion's cascade
-- is the largest single statement and finishes well inside this once the foreign-key indexes exist.
ALTER ROLE autopilot_worker_login SET statement_timeout = '600s';
--> statement-breakpoint
ALTER ROLE autopilot_privacy_login SET statement_timeout = '600s';
--> statement-breakpoint

-- T-806 (F-32): companies.added_by_user_id says which user added a company, and the table-level
-- SELECT grant let every signed-in user read it. Replace it with a column list that leaves it out.
-- Only system transactions read it (quota count, registry upsert, exports).
REVOKE SELECT ON "companies" FROM autopilot_app;
--> statement-breakpoint
GRANT SELECT ("id", "name", "normalized_name", "domain", "size_band", "industry", "created_at", "updated_at") ON "companies" TO autopilot_app;
