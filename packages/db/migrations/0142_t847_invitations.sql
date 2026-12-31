-- T-847 part 3: what an interview invitation's calendar part said. Expand only.
-- - interview_invitations: one row per interview item, for the place, link, format and
--   interviewers. A new table so that its retention is the email data's (18 months, like
--   email_events) while the item itself stays. RLS: the person's own rows (autopilot_app and
--   autopilot_worker, as for interview_items).
-- - interview_items.cancelled_at: the organizer cancelled it; the item stays so the person sees it.
-- - The Gmail fleet (autopilot_gmail, CO-28) is the writer: it reads the person's time zone to end a
--   reply-by day where they are, moves an item's time and status when an invitation changes, and
--   writes the invitation row. Each grant is as narrow as that: two columns of user_settings, three
--   columns of interview_items, and its own policy on each table (the person's own rows only).
ALTER TABLE "interview_items" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
GRANT SELECT ("cancelled_at") ON "interview_items" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."cancelled_at" IS 'class=S1 flags=';--> statement-breakpoint
CREATE TABLE "interview_invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"interview_item_id" uuid NOT NULL,
	"ical_uid" text NOT NULL,
	"sequence" integer DEFAULT 0 NOT NULL,
	"ends_at" timestamp with time zone,
	"time_zone" text,
	"location" text,
	"meeting_url" text,
	"format" text,
	"interviewers" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_invitations_format_ck" CHECK ("interview_invitations"."format" is null or "interview_invitations"."format" in ('video', 'phone', 'onsite')),
	CONSTRAINT "interview_invitations_interviewers_ck" CHECK ("interview_invitations"."interviewers" is null or cardinality("interview_invitations"."interviewers") <= 5)
);
--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_invitations" ADD CONSTRAINT "interview_invitations_interview_item_id_interview_items_id_fk" FOREIGN KEY ("interview_item_id") REFERENCES "public"."interview_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interview_invitations_item_idx" ON "interview_invitations" USING btree ("interview_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_invitations_user_uid_key" ON "interview_invitations" USING btree ("user_id","ical_uid");--> statement-breakpoint
CREATE INDEX "interview_invitations_user_idx" ON "interview_invitations" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "interview_invitations_set_updated_at" BEFORE UPDATE ON "interview_invitations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "interview_invitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "interview_invitations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "interview_invitations_user_isolation" ON "interview_invitations" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "interview_invitations" TO autopilot_app, autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "interview_invitations" IS 'owner=user item=T-847';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."interview_item_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."ical_uid" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."sequence" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."ends_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."time_zone" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."location" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."meeting_url" IS 'class=S2 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."format" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."interviewers" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_invitations"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
CREATE POLICY "interview_invitations_retention_select" ON "interview_invitations" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("interview_invitations"."created_at" < now() - interval '18 months'));--> statement-breakpoint
CREATE POLICY "interview_invitations_retention_delete" ON "interview_invitations" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("interview_invitations"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "interview_invitations" TO autopilot_gmail;--> statement-breakpoint
CREATE POLICY "interview_invitations_user_isolation_gmail" ON "interview_invitations" AS PERMISSIVE FOR ALL TO autopilot_gmail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT ("user_id", "timezone") ON "user_settings" TO autopilot_gmail;--> statement-breakpoint
CREATE POLICY "user_settings_timezone_gmail" ON "user_settings" AS PERMISSIVE FOR SELECT TO autopilot_gmail USING ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT UPDATE ("scheduled_at", "status", "cancelled_at") ON "interview_items" TO autopilot_gmail;
