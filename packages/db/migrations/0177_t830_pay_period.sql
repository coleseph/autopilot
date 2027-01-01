-- T-830: pay kept as the posting wrote it.
--
-- Until now only yearly pay was kept, so most internships and hourly jobs showed none. The yearly
-- columns (comp_min / comp_max, pay_min / pay_max) stay what every reader takes them for: a yearly
-- figure, computed from an hourly or monthly one by the documented conversion (2,080 hours, 12
-- months; packages/core/src/jobs/comp.ts) and then marked by comp_period ('hour' or 'month'; null
-- or 'year' is a stated yearly figure). pay_orig_min / pay_orig_max hold the figures as written,
-- for a period that is not a year, so an hourly job can show its hourly pay. Expand step: two new
-- nullable columns, nothing is rewritten, the release before this one never touches them.
-- The check goes on NOT VALID and is validated after, which takes no long lock.
ALTER TABLE "jobs" ADD COLUMN "pay_orig_min" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "pay_orig_max" numeric(14, 2);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_pay_orig_ck"
  CHECK (("jobs"."pay_orig_min" is null) = ("jobs"."pay_orig_max" is null)
         AND ("jobs"."pay_orig_min" is null or ("jobs"."pay_orig_min" >= 0 and "jobs"."pay_orig_min" <= "jobs"."pay_orig_max"))) NOT VALID;
--> statement-breakpoint
ALTER TABLE "jobs" VALIDATE CONSTRAINT "jobs_pay_orig_ck";
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."pay_orig_min" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."pay_orig_max" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("pay_orig_min", "pay_orig_max") ON "jobs" TO autopilot_analytics;
