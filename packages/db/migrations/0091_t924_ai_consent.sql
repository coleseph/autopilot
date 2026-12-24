-- T-924: consent to AI data use (docs/design/T-924.md section 3). Expand only.
--
-- The answer lives on the user row: `ai_consent` is `granted` or `declined` (null means never asked),
-- `ai_consent_version` is the version of the disclosure it was given to, `ai_consent_at` is when. The
-- history of changes is the ai_consent.* rows in audit_events, so there is no second table. The existing users RLS
-- (id = app_current_user_id()) covers the columns for the roles that already read and write users
-- (app, worker), which keep their table-level grants; the one new policy, for the Gmail role, is below.
--
-- The check keeps the three columns together: either none is set, or all three are.
ALTER TABLE "users" ADD COLUMN "ai_consent" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ai_consent_version" smallint;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ai_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_ai_consent_ck" CHECK (("users"."ai_consent" is null and "users"."ai_consent_version" is null and "users"."ai_consent_at" is null) or ("users"."ai_consent" in ('granted', 'declined') and "users"."ai_consent_version" >= 1 and "users"."ai_consent_at" is not null));--> statement-breakpoint
GRANT SELECT ("ai_consent", "ai_consent_version", "ai_consent_at") ON "users" TO autopilot_analytics;--> statement-breakpoint
-- The Gmail fleet (autopilot_gmail, CO-28) calls the gateway for a user, and the gateway reads this
-- answer first, so the role gets SELECT on exactly the answer columns and the id it filters by, and a
-- policy that shows only the transaction's own user row. It reads nothing else on users.
GRANT SELECT ("id", "ai_consent", "ai_consent_version", "ai_consent_at") ON "users" TO autopilot_gmail;--> statement-breakpoint
CREATE POLICY "users_ai_consent_gmail" ON "users" AS PERMISSIVE FOR SELECT TO autopilot_gmail USING ("id" = app_current_user_id());--> statement-breakpoint
COMMENT ON COLUMN "users"."ai_consent" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "users"."ai_consent_version" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "users"."ai_consent_at" IS 'class=S1 flags=';
