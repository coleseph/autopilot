CREATE TABLE "event_bookings" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_id" uuid NOT NULL,
	"slot_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'booked' NOT NULL,
	"joined_to" uuid,
	"first_name" text,
	"intro" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_bookings_state_ck" CHECK ("event_bookings"."state" in ('booked', 'cancelled', 'done', 'missed')),
	CONSTRAINT "event_bookings_first_name_ck" CHECK ("event_bookings"."first_name" is null or length("event_bookings"."first_name") <= 80),
	CONSTRAINT "event_bookings_intro_ck" CHECK ("event_bookings"."intro" is null or length("event_bookings"."intro") <= 500)
);
--> statement-breakpoint
CREATE TABLE "event_booth_jobs" (
	"booth_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_booth_jobs_pk" PRIMARY KEY("booth_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "event_booths" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"table_number" text,
	"queue_state" text DEFAULT 'closed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_booths_event_org_key" UNIQUE("event_id","org_id"),
	CONSTRAINT "event_booths_text_ck" CHECK (length("event_booths"."text") <= 5000),
	CONSTRAINT "event_booths_table_ck" CHECK ("event_booths"."table_number" is null or length("event_booths"."table_number") <= 20),
	CONSTRAINT "event_booths_queue_ck" CHECK ("event_booths"."queue_state" in ('closed', 'open', 'paused'))
);
--> statement-breakpoint
CREATE TABLE "event_orgs" (
	"event_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"role" text NOT NULL,
	"state" text DEFAULT 'invited' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_orgs_pk" PRIMARY KEY("event_id","org_id"),
	CONSTRAINT "event_orgs_role_ck" CHECK ("event_orgs"."role" in ('co_host', 'employer')),
	CONSTRAINT "event_orgs_state_ck" CHECK ("event_orgs"."state" in ('invited', 'accepted', 'declined', 'withdrawn', 'paused'))
);
--> statement-breakpoint
CREATE TABLE "event_registrations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"state" text DEFAULT 'registered' NOT NULL,
	"checked_in_at" timestamp with time zone,
	"code_ref" text NOT NULL,
	"device_check" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_registrations_event_user_key" UNIQUE("event_id","user_id"),
	CONSTRAINT "event_registrations_state_ck" CHECK ("event_registrations"."state" in ('registered', 'waitlisted', 'cancelled')),
	CONSTRAINT "event_registrations_code_ck" CHECK ("event_registrations"."code_ref" ~ '^[A-Za-z0-9_-]{8,32}$'),
	CONSTRAINT "event_registrations_device_ck" CHECK ("event_registrations"."device_check" is null or (jsonb_typeof("event_registrations"."device_check") = 'object' and pg_column_size("event_registrations"."device_check") <= 1024))
);
--> statement-breakpoint
CREATE TABLE "event_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"room" text,
	"capacity" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_sessions_type_ck" CHECK ("event_sessions"."type" in ('talk', 'panel', 'table')),
	CONSTRAINT "event_sessions_times_ck" CHECK ("event_sessions"."ends_at" > "event_sessions"."starts_at"),
	CONSTRAINT "event_sessions_title_ck" CHECK (length("event_sessions"."title") between 1 and 200),
	CONSTRAINT "event_sessions_room_ck" CHECK ("event_sessions"."room" is null or length("event_sessions"."room") <= 100),
	CONSTRAINT "event_sessions_capacity_ck" CHECK ("event_sessions"."capacity" between 1 and 1000 and ("event_sessions"."type" <> 'table' or "event_sessions"."capacity" <= 6))
);
--> statement-breakpoint
CREATE TABLE "event_slots" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_id" uuid NOT NULL,
	"booth_id" uuid,
	"mentor_id" uuid,
	"rep_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_slots_owner_ck" CHECK (("event_slots"."booth_id" is not null)::int + ("event_slots"."mentor_id" is not null)::int = 1),
	CONSTRAINT "event_slots_state_ck" CHECK ("event_slots"."state" in ('open', 'booked', 'offered', 'closed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"host_org_id" uuid,
	"kind" text NOT NULL,
	"place" text NOT NULL,
	"access" text DEFAULT 'open' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"address" text,
	"time_zone" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"capacity" integer NOT NULL,
	"slot_minutes" integer DEFAULT 10 NOT NULL,
	"buffer_minutes" integer DEFAULT 2 NOT NULL,
	"booking_opens_at" timestamp with time zone,
	"round2_opens_at" timestamp with time zone,
	"open_to_all_at" timestamp with time zone,
	"listed" boolean DEFAULT false NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_kind_ck" CHECK ("events"."kind" in ('fair', 'info_session', 'panel', 'coffee_chats', 'meetup')),
	CONSTRAINT "events_place_ck" CHECK ("events"."place" in ('online', 'in_person', 'both')),
	CONSTRAINT "events_access_ck" CHECK ("events"."access" in ('open', 'school_email', 'invitation')),
	CONSTRAINT "events_status_ck" CHECK ("events"."status" in ('draft', 'checking', 'published', 'live', 'ended', 'reported', 'held', 'cancelled')),
	CONSTRAINT "events_times_ck" CHECK ("events"."ends_at" > "events"."starts_at"),
	CONSTRAINT "events_title_ck" CHECK (length("events"."title") between 1 and 200),
	CONSTRAINT "events_text_ck" CHECK (length("events"."text") <= 20000),
	CONSTRAINT "events_capacity_ck" CHECK ("events"."capacity" between 1 and (CASE "events"."kind"
        WHEN 'fair' THEN (CASE WHEN "events"."place" = 'online' THEN 400 ELSE 5000 END)
        WHEN 'coffee_chats' THEN 400
        ELSE (CASE WHEN "events"."place" = 'online' THEN 200 ELSE 1000 END) END)),
	CONSTRAINT "events_grid_ck" CHECK ("events"."slot_minutes" between 5 and 60 and "events"."buffer_minutes" between 0 and 30),
	CONSTRAINT "events_address_ck" CHECK ("events"."status" in ('draft', 'cancelled') or "events"."place" = 'online' or ("events"."address" is not null and length("events"."address") between 1 and 500)),
	CONSTRAINT "events_rounds_ck" CHECK (("events"."booking_opens_at" is null or "events"."round2_opens_at" is null or "events"."booking_opens_at" <= "events"."round2_opens_at") and ("events"."round2_opens_at" is null or "events"."open_to_all_at" is null or "events"."round2_opens_at" <= "events"."open_to_all_at"))
);
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD COLUMN "kind" text DEFAULT 'employer' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_bookings" ADD CONSTRAINT "event_bookings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_bookings" ADD CONSTRAINT "event_bookings_joined_fk" FOREIGN KEY ("joined_to") REFERENCES "public"."event_bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_booth_jobs" ADD CONSTRAINT "event_booth_jobs_booth_id_event_booths_id_fk" FOREIGN KEY ("booth_id") REFERENCES "public"."event_booths"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_booths" ADD CONSTRAINT "event_booths_event_org_fk" FOREIGN KEY ("event_id","org_id") REFERENCES "public"."event_orgs"("event_id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_orgs" ADD CONSTRAINT "event_orgs_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_orgs" ADD CONSTRAINT "event_orgs_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_sessions" ADD CONSTRAINT "event_sessions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_slots" ADD CONSTRAINT "event_slots_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_slots" ADD CONSTRAINT "event_slots_booth_id_event_booths_id_fk" FOREIGN KEY ("booth_id") REFERENCES "public"."event_booths"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_slots" ADD CONSTRAINT "event_slots_rep_id_employer_users_id_fk" FOREIGN KEY ("rep_id") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_host_org_id_employer_orgs_id_fk" FOREIGN KEY ("host_org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_employer_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_bookings_slot_key" ON "event_bookings" USING btree ("slot_id") WHERE state = 'booked';--> statement-breakpoint
CREATE UNIQUE INDEX "event_bookings_user_time_key" ON "event_bookings" USING btree ("event_id","user_id","starts_at") WHERE state = 'booked';--> statement-breakpoint
CREATE INDEX "event_bookings_event_idx" ON "event_bookings" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "event_bookings_slot_idx" ON "event_bookings" USING btree ("slot_id");--> statement-breakpoint
CREATE INDEX "event_bookings_joined_idx" ON "event_bookings" USING btree ("joined_to");--> statement-breakpoint
CREATE INDEX "event_bookings_user_idx" ON "event_bookings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "event_booths_org_idx" ON "event_booths" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "event_orgs_org_idx" ON "event_orgs" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_registrations_code_key" ON "event_registrations" USING btree ("event_id","code_ref");--> statement-breakpoint
CREATE INDEX "event_registrations_event_idx" ON "event_registrations" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "event_registrations_user_idx" ON "event_registrations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "event_sessions_event_idx" ON "event_sessions" USING btree ("event_id","starts_at");--> statement-breakpoint
CREATE INDEX "event_slots_event_idx" ON "event_slots" USING btree ("event_id","starts_at");--> statement-breakpoint
CREATE INDEX "event_slots_booth_idx" ON "event_slots" USING btree ("booth_id");--> statement-breakpoint
CREATE INDEX "event_slots_rep_idx" ON "event_slots" USING btree ("rep_id");--> statement-breakpoint
CREATE INDEX "events_host_idx" ON "events" USING btree ("host_org_id","starts_at");--> statement-breakpoint
CREATE INDEX "events_public_idx" ON "events" USING btree ("starts_at") WHERE status in ('published', 'live') and listed;--> statement-breakpoint
CREATE INDEX "events_created_by_idx" ON "events" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD CONSTRAINT "employer_orgs_kind_ck" CHECK ("employer_orgs"."kind" IN ('employer', 'school', 'student_org'));--> statement-breakpoint
CREATE TRIGGER "events_set_updated_at" BEFORE UPDATE ON "events" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "event_orgs_set_updated_at" BEFORE UPDATE ON "event_orgs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "event_booths_set_updated_at" BEFORE UPDATE ON "event_booths" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "event_sessions_set_updated_at" BEFORE UPDATE ON "event_sessions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "event_registrations_set_updated_at" BEFORE UPDATE ON "event_registrations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "event_slots_set_updated_at" BEFORE UPDATE ON "event_slots" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "event_bookings_set_updated_at" BEFORE UPDATE ON "event_bookings" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_orgs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_orgs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_booths" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_booths" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_booth_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_booth_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_registrations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_registrations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_slots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_slots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_bookings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_bookings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ("kind") ON "employer_orgs" TO autopilot_employer;--> statement-breakpoint
-- The organisation side (T-835 section 8, "org"): read only here. The host and the organisations
-- taking part read their own rows; every write comes with T-836 through audited functions. A school
-- or student organisation reads these tables the same way, but `kind` keeps it away from jobs.
GRANT SELECT ON "event_orgs" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "event_orgs_employer" ON "event_orgs" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (org_id = app_current_employer_org());--> statement-breakpoint
GRANT SELECT ON "events" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "events_employer" ON "events" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (host_org_id = app_current_employer_org()
     OR id IN (SELECT o.event_id FROM event_orgs o WHERE o.org_id = app_current_employer_org()));--> statement-breakpoint
GRANT SELECT ON "event_booths" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "event_booths_employer" ON "event_booths" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (org_id = app_current_employer_org());--> statement-breakpoint
GRANT SELECT ON "event_booth_jobs" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "event_booth_jobs_employer" ON "event_booth_jobs" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (booth_id IN (SELECT b.id FROM event_booths b WHERE b.org_id = app_current_employer_org()));--> statement-breakpoint
GRANT SELECT ON "event_sessions" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "event_sessions_employer" ON "event_sessions" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
-- The candidate side: published events are public, so the app role reads them. Candidates read no
-- `is_test` event, no draft, held or cancelled one, and no `created_by`. An invitation or school-email
-- event (address included) is read only by a person who registered for it; the registering and
-- invitation definers (parts 2 and 3) widen that.
GRANT SELECT ("id", "host_org_id", "kind", "place", "access", "status", "title", "text", "address", "time_zone", "starts_at", "ends_at", "capacity", "slot_minutes", "buffer_minutes", "booking_opens_at", "round2_opens_at", "open_to_all_at", "listed") ON "events" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "events_candidate" ON "events" AS PERMISSIVE FOR SELECT TO autopilot_app, autopilot_worker
  USING (status IN ('published', 'live', 'ended', 'reported') AND NOT is_test
    AND ((access = 'open' AND listed)
      OR id IN (SELECT r.event_id FROM event_registrations r WHERE r.user_id = app_current_user_id())));--> statement-breakpoint
GRANT SELECT ("event_id", "org_id", "role", "state") ON "event_orgs" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_orgs_candidate" ON "event_orgs" AS PERMISSIVE FOR SELECT TO autopilot_app
  USING (state = 'accepted' AND event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
GRANT SELECT ("id", "event_id", "org_id", "text", "table_number", "queue_state") ON "event_booths" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_booths_candidate" ON "event_booths" AS PERMISSIVE FOR SELECT TO autopilot_app
  USING (event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
GRANT SELECT ("booth_id", "job_id") ON "event_booth_jobs" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_booth_jobs_candidate" ON "event_booth_jobs" AS PERMISSIVE FOR SELECT TO autopilot_app
  USING (booth_id IN (SELECT b.id FROM event_booths b));--> statement-breakpoint
GRANT SELECT ("id", "event_id", "type", "title", "starts_at", "ends_at", "room", "capacity") ON "event_sessions" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_sessions_candidate" ON "event_sessions" AS PERMISSIVE FOR SELECT TO autopilot_app
  USING (event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
-- A candidate's own registrations and bookings; the employer role holds no grant. The policy covers
-- every command, but only SELECT is granted: writes come with
-- the registering and booking definers (T-837 parts 2 and 3).
GRANT SELECT ON "event_registrations" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_registrations_own" ON "event_registrations" AS PERMISSIVE FOR ALL TO autopilot_app, autopilot_worker
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint
GRANT SELECT ON "event_bookings" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_bookings_own" ON "event_bookings" AS PERMISSIVE FOR ALL TO autopilot_app, autopilot_worker
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint
-- event_slots: no role holds a grant. Policies come with the booking definer (part 3).
-- The one writer of events.status (T-835 section 2.1): the migrator holds the only UPDATE grant on
-- the column, and two definers write it, both through the one table of allowed moves below. The
-- host's (an owner or recruiter of the host organisation) is an employer function, so it reads the
-- employer identity and pins every candidate setting. The sweep's (system scope event_sweep, worker
-- role) pins the employer identity. Staff moves (held to published or draft, cancelling a live
-- event) come with T-836 and the staff console.
GRANT SELECT, UPDATE ("status") ON "events" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "events_definer_host" ON "events" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (host_org_id = app_current_employer_org()) WITH CHECK (host_org_id = app_current_employer_org());--> statement-breakpoint
CREATE POLICY "events_definer_sweep" ON "events" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_system_scope() = 'event_sweep') WITH CHECK (app_current_system_scope() = 'event_sweep');--> statement-breakpoint
-- Audit rows of the sweep have no employer user: the actor check lets `system.%` actions through, and
-- the migrator may insert only those, only under scope event_sweep (the host's own insert policy stays).
ALTER TABLE "employer_audit_events" DROP CONSTRAINT IF EXISTS "employer_audit_events_actor_ck";--> statement-breakpoint
ALTER TABLE "employer_audit_events" ADD CONSTRAINT "employer_audit_events_actor_ck" CHECK ("employer_user_id" IS NOT NULL OR "action" LIKE 'verification.%' OR "action" LIKE 'system.%');--> statement-breakpoint
CREATE POLICY "employer_audit_events_event_sweep" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (employer_user_id IS NULL AND action LIKE 'system.event.%' AND app_current_system_scope() = 'event_sweep');--> statement-breakpoint
-- The table of allowed moves. packages/core/src/events/lifecycle.ts holds the same table;
-- events-lifecycle.int.test.ts runs both over every pair of states and actors.
CREATE FUNCTION event_move_allowed(p_from text, p_to text, p_actor text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_actor
    WHEN 'host' THEN
         (p_from = 'draft' AND p_to = 'checking')
      OR (p_from = 'live' AND p_to = 'ended')
      OR (p_from IN ('draft', 'checking', 'held', 'published') AND p_to = 'cancelled')
    WHEN 'worker' THEN
         (p_from = 'checking' AND p_to IN ('published', 'held'))
      OR (p_from = 'published' AND p_to IN ('live', 'held'))
      OR (p_from = 'live' AND p_to = 'ended')
      OR (p_from = 'ended' AND p_to = 'reported')
    ELSE false
  END
$$;--> statement-breakpoint
ALTER FUNCTION event_move_allowed(text, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_move_allowed(text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_move_allowed(text, text, text) TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION employer_event_transition(p_event uuid, p_to text, p_reason text, p_trace text)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.user_id = '' SET app.system_scope = '' SET app.staff_id = '' SET app.state_transition = '' SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_ev events%ROWTYPE;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'not allowed to change this event' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NOT NULL AND p_reason !~ '^[a-z][a-z0-9_]{0,40}$' THEN
    RAISE EXCEPTION 'the reason is a code from a closed list' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_ev FROM events WHERE id = p_event AND host_org_id = v_org FOR UPDATE;
  IF v_ev.id IS NULL THEN
    RAISE EXCEPTION 'no such event' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT event_move_allowed(v_ev.status, p_to, 'host') THEN
    RAISE EXCEPTION 'an event cannot go from % to %', v_ev.status, p_to USING ERRCODE = 'check_violation';
  END IF;
  IF p_to = 'cancelled' AND p_reason IS NULL THEN
    RAISE EXCEPTION 'a cancel needs a reason' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE events SET status = p_to WHERE id = p_event;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'event.' || p_to, 'event', p_event::text || COALESCE(':' || p_reason, ''), p_trace);
  RETURN p_to;
END $$;--> statement-breakpoint
CREATE FUNCTION event_transition(p_event uuid, p_to text, p_reason text, p_trace text)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.employer_user_id = '' SET app.employer_org_id = ''
AS $$
DECLARE
  v_ev events%ROWTYPE;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'event_sweep' THEN
    RAISE EXCEPTION 'event_transition needs system scope event_sweep and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason IS NOT NULL AND p_reason !~ '^[a-z][a-z0-9_]{0,40}$' THEN
    RAISE EXCEPTION 'the reason is a code from a closed list' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_ev FROM events WHERE id = p_event FOR UPDATE;
  IF v_ev.id IS NULL THEN
    RAISE EXCEPTION 'no such event' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT event_move_allowed(v_ev.status, p_to, 'worker') THEN
    RAISE EXCEPTION 'an event cannot go from % to %', v_ev.status, p_to USING ERRCODE = 'check_violation';
  END IF;
  IF p_to = 'held' AND p_reason IS NULL THEN
    RAISE EXCEPTION 'a hold needs a reason' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE events SET status = p_to WHERE id = p_event;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_ev.host_org_id, NULL, 'system.event.' || p_to, 'event', p_event::text || COALESCE(':' || p_reason, ''), p_trace);
  RETURN p_to;
END $$;--> statement-breakpoint
ALTER FUNCTION employer_event_transition(uuid, text, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION event_transition(uuid, text, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_event_transition(uuid, text, text, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_transition(uuid, text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_event_transition(uuid, text, text, text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_transition(uuid, text, text, text) TO autopilot_worker;--> statement-breakpoint
CREATE POLICY "event_registrations_retention_select" ON "event_registrations" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("event_registrations"."created_at" < now() - interval '12 months'));--> statement-breakpoint
CREATE POLICY "event_registrations_retention_delete" ON "event_registrations" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("event_registrations"."created_at" < now() - interval '12 months'));--> statement-breakpoint
CREATE POLICY "event_slots_retention_select" ON "event_slots" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "events" p WHERE p."id" = "event_slots"."event_id" AND p."ends_at" < now() - interval '90 days')));--> statement-breakpoint
CREATE POLICY "event_slots_retention_delete" ON "event_slots" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "events" p WHERE p."id" = "event_slots"."event_id" AND p."ends_at" < now() - interval '90 days')));--> statement-breakpoint
CREATE POLICY "event_bookings_retention_select" ON "event_bookings" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "events" p WHERE p."id" = "event_bookings"."event_id" AND p."ends_at" < now() - interval '90 days')));--> statement-breakpoint
CREATE POLICY "event_bookings_retention_delete" ON "event_bookings" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "events" p WHERE p."id" = "event_bookings"."event_id" AND p."ends_at" < now() - interval '90 days')));

--> statement-breakpoint
COMMENT ON COLUMN "events"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."host_org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."kind" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."place" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."access" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."title" IS 'class=S1 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "events"."text" IS 'class=S1 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "events"."address" IS 'class=S1 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "events"."time_zone" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."starts_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."ends_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."capacity" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."slot_minutes" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."buffer_minutes" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."booking_opens_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."round2_opens_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."open_to_all_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."listed" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."is_test" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."created_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "events"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_orgs"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_orgs"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_orgs"."role" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_orgs"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_orgs"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_orgs"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."text" IS 'class=S1 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."table_number" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."queue_state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booths"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booth_jobs"."booth_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booth_jobs"."job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_booth_jobs"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."type" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."title" IS 'class=S1 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."starts_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."ends_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."room" IS 'class=S1 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."capacity" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_sessions"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."checked_in_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."code_ref" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."device_check" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."booth_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."mentor_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."rep_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."starts_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_slots"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."slot_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."starts_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."joined_to" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."first_name" IS 'class=S2 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."intro" IS 'class=S2 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_bookings"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
-- Retention purge (worker, scope retention_purge): delete grants on the three candidate tables, and a
-- read of events (id, ends_at) limited to events that ended over 90 days ago, which is all the slot and
-- booking policies need. Nothing deletes an event row in part 1; a later purge of events must delete
-- their slots and bookings first (no foreign key reaches them, so they would stay behind).
GRANT SELECT, DELETE ON "event_registrations", "event_slots", "event_bookings" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "ends_at") ON "events" TO autopilot_worker;--> statement-breakpoint
CREATE POLICY "events_retention_select" ON "events" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND "events"."ends_at" < now() - interval '90 days');
