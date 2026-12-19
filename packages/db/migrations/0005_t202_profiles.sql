-- T-202 (docs/design/T-202.md section 4): expand-only. No profile rows exist yet, so NOT NULL and unique constraints are safe.
ALTER TABLE "profile_answer_overrides" ALTER COLUMN "profile_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_answer_overrides" ALTER COLUMN "intent_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_preferences" ALTER COLUMN "profile_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_resume_variants" ALTER COLUMN "profile_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_titles" ALTER COLUMN "profile_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "profile_preferences_profile_key" ON "profile_preferences" USING btree ("profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_titles_profile_title_key" ON "profile_titles" USING btree ("profile_id","title_id");--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_one_default_per_user" ON "profiles" USING btree ("user_id") WHERE "profiles"."is_default" and "profiles"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_user_name_active_key" ON "profiles" USING btree ("user_id",lower("name")) WHERE "profiles"."archived_at" is null;--> statement-breakpoint
ALTER TABLE "profile_answer_overrides" ADD CONSTRAINT "profile_answer_overrides_no_ciphertext_ck" CHECK ("profile_answer_overrides"."enc_value" is null);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_daily_cap_ck" CHECK ("profiles"."daily_cap" between 1 and 25);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_weekly_cap_ck" CHECK ("profiles"."weekly_cap" between 1 and 100);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_fit_threshold_ck" CHECK ("profiles"."fit_threshold" between 50 and 100);