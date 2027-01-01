-- T-854 part 2b: "Where are you now?" (student, recent graduate, working, between jobs, changing field)
-- and the month a student finishes or finished. Expand-only: two nullable columns on profile_preferences,
-- null reads as "not said". The row's policies and the app and worker grants cover them, and the data
-- export and the account deletion already take the whole row. Nothing is inferred from age.
ALTER TABLE "profile_preferences" ADD COLUMN "career_stage" text;--> statement-breakpoint
ALTER TABLE "profile_preferences" ADD COLUMN "graduation_month" text;--> statement-breakpoint
ALTER TABLE "profile_preferences" ADD CONSTRAINT "profile_preferences_career_stage_ck"
  CHECK ("career_stage" is null or "career_stage" in ('student', 'recent_graduate', 'working', 'between_jobs', 'changing_field')) NOT VALID;--> statement-breakpoint
ALTER TABLE "profile_preferences" VALIDATE CONSTRAINT "profile_preferences_career_stage_ck";--> statement-breakpoint
ALTER TABLE "profile_preferences" ADD CONSTRAINT "profile_preferences_graduation_ck"
  CHECK ("graduation_month" is null or "graduation_month" ~ '^(199[0-9]|20[0-9][0-9])-(0[1-9]|1[0-2])$') NOT VALID;--> statement-breakpoint
ALTER TABLE "profile_preferences" VALIDATE CONSTRAINT "profile_preferences_graduation_ck";--> statement-breakpoint
GRANT SELECT ("career_stage") ON "profile_preferences" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."career_stage" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."graduation_month" IS 'class=S2 flags=';
