-- T-854 part 3: what early-career kind the rules read from a posting (internship, co-op, graduate
-- programme or entry level) and whether an entry level posting asks for three years or more.
-- Expand step only: two nullable columns, nothing is rewritten here, and the release before this one
-- never touches them. Jobs stored before this release get their kind when the rules step reads them
-- again (a job whose text changes, or a rules re-run). The kind says nothing about a person: it is a
-- fact of the posting, read by fixed rules (packages/core/src/jobs/early-career.ts).
ALTER TABLE "jobs" ADD COLUMN "early_career_kind" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "early_career_asked_too_much" boolean;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_early_career_kind_ck"
  CHECK ("jobs"."early_career_kind" in ('internship', 'co_op', 'graduate_program', 'entry_level')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_early_career_pair_ck"
  CHECK (("jobs"."early_career_kind" is null) = ("jobs"."early_career_asked_too_much" is null)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_early_career_kind_ck";
--> statement-breakpoint
ALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_early_career_pair_ck";
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."early_career_kind" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."early_career_asked_too_much" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("early_career_kind", "early_career_asked_too_much") ON "jobs" TO autopilot_analytics;
