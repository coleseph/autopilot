-- T-869: the kinds of job a person is open to (permanent, contract, internship), so that what a visitor
-- said before signing up has a home. Expand-only: nullable, null reads as "not said". Nothing scores by it
-- until jobs carry a work type (T-830). The row's policies and the app and worker grants cover it.
ALTER TABLE "profile_preferences" ADD COLUMN "work_types" text[];--> statement-breakpoint
GRANT SELECT ("work_types") ON "profile_preferences" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "profile_preferences"."work_types" IS 'class=S1 flags=';
