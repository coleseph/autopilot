-- T-931: the device list says which phone is which. A phone pairing may record its operating system
-- ('ios' or 'android'), sent once at pairing and copied to each refresh row of the pairing. Expand
-- only: one nullable column and a check that only a mobile row has it, with one of the two values.
-- Older builds send nothing and stay null. The value is not personal data (no model, no version),
-- so it is S1. It is client-asserted: a display label only, never an input to authorization, rate
-- limits or push routing (push routes by the token's provider). It keeps the table's existing RLS policy; analytics may read the column like the other S1 ones.
ALTER TABLE "extension_pairings" ADD COLUMN "platform" text;
--> statement-breakpoint
ALTER TABLE "extension_pairings" ADD CONSTRAINT "extension_pairings_platform_ck" CHECK ("extension_pairings"."platform" IS NULL OR ("extension_pairings"."audience" = 'mobile' AND "extension_pairings"."platform" IN ('ios', 'android')));
--> statement-breakpoint
COMMENT ON COLUMN "extension_pairings"."platform" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("platform") ON "extension_pairings" TO autopilot_analytics;
