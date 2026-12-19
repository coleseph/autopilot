-- T-301: every source and every job row carries terms flags (AC 3). Expand-only: no rows exist yet.
-- The full shape is TermsFlagsSchema in @autopilot/contracts; the CHECK pins the required keys.
ALTER TABLE "job_sources" ALTER COLUMN "terms_flags" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ALTER COLUMN "terms_flags" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "job_sources" ADD CONSTRAINT "job_sources_terms_flags_ck" CHECK (jsonb_typeof("job_sources"."terms_flags") = 'object' and "job_sources"."terms_flags" ?& array['v', 'source', 'access', 'automatedApply', 'attributionRequired', 'rawRetentionDays', 'reviewedAt']);--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_terms_flags_ck" CHECK (jsonb_typeof("jobs"."terms_flags") = 'object' and "jobs"."terms_flags" ?& array['v', 'source', 'access', 'automatedApply', 'attributionRequired', 'rawRetentionDays', 'reviewedAt']);
