-- T-830: the employment type of a job (full-time, part-time, contract, internship, temporary).
--
-- employment_type is what the posting states (employment_type_source 'ats'), else what the rules
-- read from the title's own words ('title'), else null: a posting that says nothing has no type, so
-- matching by type (T-830's last part) never drops it. Expand step only: two new nullable columns,
-- nothing is rewritten here, and the release before this one never touches them. Jobs stored
-- before this release get their type when the rules step reads them again.
ALTER TABLE "jobs" ADD COLUMN "employment_type" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "employment_type_source" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_employment_type_ck"
  CHECK ("jobs"."employment_type" in ('full_time', 'part_time', 'contract', 'internship', 'temporary'));
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_employment_type_source_ck"
  CHECK ("jobs"."employment_type_source" in ('ats', 'title'));
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_employment_type_pair_ck"
  CHECK (("jobs"."employment_type" is null) = ("jobs"."employment_type_source" is null));
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."employment_type" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."employment_type_source" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("employment_type", "employment_type_source") ON "jobs" TO autopilot_analytics;
