-- T-955: one approval that covers later sends (docs/design/T-955.md section 4). Expand only.
--
-- send_approvals: one row per user, the CURRENT approval only; every grant, widening, narrowing and
-- withdrawal is an audit event. `approval_id` is new on each grant and widening, and is stored on the
-- send it authorises (application_events.approval_id). The profiles it covers are rows in
-- send_approval_profiles (review condition 5), so a deleted profile drops out, and the composite FK
-- to profiles(id, user_id) means a profile that is not the user's cannot be covered, whatever a route does.
-- Excluded companies are not user-owned rows, so they stay an array and the route checks each exists.
--
-- Users: the app role reads, inserts and updates its own row and join rows (RLS on user_id, FORCEd). There
-- is no delete grant on send_approvals: withdrawal is an update, so the history stays in audit. The worker
-- reads, and may lock the row: the send check runs `SELECT ... FOR UPDATE` on it (review condition 1),
-- which needs UPDATE on at least one column, so the worker gets UPDATE on changed_at only.
--
-- The guard trigger pins D2 in the database: a withdrawn row can become active only with a new
-- approval_id. The text version is checked by the route, because a trigger cannot know the constant.
CREATE UNIQUE INDEX "profiles_id_user_key" ON "profiles" USING btree ("id","user_id");--> statement-breakpoint
CREATE TABLE "send_approvals" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"status" text NOT NULL,
	"text_version" smallint NOT NULL,
	"daily_limit" smallint NOT NULL,
	"min_fit" smallint NOT NULL,
	"excluded_company_ids" uuid[] DEFAULT '{}' NOT NULL,
	"answer_groups" text[] DEFAULT '{}' NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"granted_client" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "send_approvals_user_key" UNIQUE("user_id"),
	CONSTRAINT "send_approvals_status_ck" CHECK ("send_approvals"."status" in ('active', 'withdrawn')),
	CONSTRAINT "send_approvals_text_version_ck" CHECK ("send_approvals"."text_version" >= 1),
	CONSTRAINT "send_approvals_daily_limit_ck" CHECK ("send_approvals"."daily_limit" between 1 and 20),
	CONSTRAINT "send_approvals_min_fit_ck" CHECK ("send_approvals"."min_fit" between 0 and 100),
	CONSTRAINT "send_approvals_groups_ck" CHECK ("send_approvals"."answer_groups" <@ ARRAY['contact', 'history', 'eligibility', 'self_id', 'consents']::text[]),
	CONSTRAINT "send_approvals_client_ck" CHECK ("send_approvals"."granted_client" in ('web', 'ios', 'android')),
	CONSTRAINT "send_approvals_withdrawn_ck" CHECK (("send_approvals"."status" = 'withdrawn') = ("send_approvals"."withdrawn_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "send_approvals" ADD CONSTRAINT "send_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "send_approval_profiles" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "send_approval_profiles_key" UNIQUE("user_id","profile_id")
);
--> statement-breakpoint
ALTER TABLE "send_approval_profiles" ADD CONSTRAINT "send_approval_profiles_approval_fk" FOREIGN KEY ("user_id") REFERENCES "public"."send_approvals"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_approval_profiles" ADD CONSTRAINT "send_approval_profiles_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_approval_profiles" ADD CONSTRAINT "send_approval_profiles_profile_fk" FOREIGN KEY ("profile_id","user_id") REFERENCES "public"."profiles"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "send_approval_profiles_profile_idx" ON "send_approval_profiles" USING btree ("profile_id","user_id");--> statement-breakpoint
CREATE TRIGGER "send_approvals_set_updated_at" BEFORE UPDATE ON "send_approvals" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "send_approval_profiles_set_updated_at" BEFORE UPDATE ON "send_approval_profiles" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE FUNCTION app_send_approval_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD."status" = 'withdrawn' AND NEW."status" = 'active' AND NEW."approval_id" = OLD."approval_id" THEN
    RAISE EXCEPTION 'a withdrawn send approval needs a new approval id to become active again'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."user_id" <> OLD."user_id" THEN
    RAISE EXCEPTION 'a send approval cannot change owner' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "send_approvals_guard" BEFORE UPDATE ON "send_approvals" FOR EACH ROW EXECUTE FUNCTION app_send_approval_guard();--> statement-breakpoint
ALTER TABLE "send_approvals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_approvals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_approval_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_approval_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "send_approvals_user_isolation" ON "send_approvals" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "send_approval_profiles_user_isolation" ON "send_approval_profiles" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "send_approvals" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "send_approval_profiles" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ON "send_approvals" TO autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("changed_at") ON "send_approvals" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ON "send_approval_profiles" TO autopilot_worker;--> statement-breakpoint
-- Which approval covered a send: set only on start_submit for a covered send (D2).
ALTER TABLE "application_events" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
GRANT SELECT ("approval_id") ON "application_events" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "send_approvals" IS 'owner=user item=T-955';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."approval_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."text_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."daily_limit" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."min_fit" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."excluded_company_ids" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."answer_groups" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."granted_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."changed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."withdrawn_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."granted_client" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approvals"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON TABLE "send_approval_profiles" IS 'owner=user item=T-955';--> statement-breakpoint
COMMENT ON COLUMN "send_approval_profiles"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approval_profiles"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approval_profiles"."profile_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approval_profiles"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_approval_profiles"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_events"."approval_id" IS 'class=S1 flags=';
