-- T-403: expand-only. The first cover letter written for a profile needs the user's approval; this records when it was given.
ALTER TABLE "profiles" ADD COLUMN "cover_template_approved_at" timestamp with time zone;--> statement-breakpoint
GRANT SELECT ("cover_template_approved_at") ON "profiles" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "profiles"."cover_template_approved_at" IS 'class=S1 flags=';
