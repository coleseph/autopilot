-- T-854 part 3b: the search read model carries what early-career kind each role's main posting is,
-- so search can put the right roles first for a person who said where they are now. Expand step only:
-- two nullable columns with no default, nothing rewritten here. Rows get a kind the next time their
-- role is refreshed (the content hash includes it); until then a role has no kind and is treated as
-- "not stated" by the order. The kind describes the posting, never a person.
ALTER TABLE "job_search" ADD COLUMN "early_career_kind" text;
--> statement-breakpoint
ALTER TABLE "job_search" ADD COLUMN "early_career_asked_too_much" boolean;
--> statement-breakpoint
ALTER TABLE "job_search" ADD CONSTRAINT "job_search_early_career_kind_ck"
  CHECK ("job_search"."early_career_kind" in ('internship', 'co_op', 'graduate_program', 'entry_level')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "job_search" ADD CONSTRAINT "job_search_early_career_pair_ck"
  CHECK (("job_search"."early_career_kind" is null) = ("job_search"."early_career_asked_too_much" is null)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "job_search" VALIDATE CONSTRAINT "job_search_early_career_kind_ck";
--> statement-breakpoint
ALTER TABLE "job_search" VALIDATE CONSTRAINT "job_search_early_career_pair_ck";
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."early_career_kind" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_search"."early_career_asked_too_much" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("early_career_kind", "early_career_asked_too_much") ON "job_search" TO autopilot_analytics;
