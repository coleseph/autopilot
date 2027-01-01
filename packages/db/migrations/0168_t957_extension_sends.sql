-- T-957 part 1 (docs/design/T-957.md section 6): the extension becomes a second channel of the
-- T-409 attempt. Expand only: a row written by code that does not know the channel is a runner row.
--
-- 1. auto_attempts gains `channel`, `pairing_id` and the state `permit_issued`. The guard keeps
--    both columns immutable and gives each channel its own path to the click: the runner goes
--    bundle_served -> submit_intent, the extension only through permit_issued.
--    `pairing_id` is the paired browser (extension_pairings.pairing_id, the `pid` of its access
--    token). It has no foreign key: a pairing has one row per refresh token, so it is not unique.
-- 2. `auto_attempts_open_key` covers the new state too, so the runner and the extension exclude each
--    other for an application. `auto_attempts_active_key` (T-409) says the same without the new state
--    and stays for the release that runs now; a later contract migration drops it. Another index
--    allows one active extension attempt per user.
-- 3. send_permits holds the one-use permit: the hash only, bound to an attempt, a browser, a host
--    and a path, for 60 seconds.
-- 4. The T-959 definers read the channel (owed since #762 and #798).
ALTER TABLE "auto_attempts" ADD COLUMN "channel" text DEFAULT 'runner' NOT NULL;--> statement-breakpoint
ALTER TABLE "auto_attempts" ADD COLUMN "pairing_id" uuid;--> statement-breakpoint
ALTER TABLE "auto_attempts" ADD CONSTRAINT "auto_attempts_channel_ck" CHECK ("auto_attempts"."channel" in ('runner', 'extension') AND ("auto_attempts"."channel" = 'extension') = ("auto_attempts"."pairing_id" is not null));--> statement-breakpoint
ALTER TABLE "auto_attempts" DROP CONSTRAINT "auto_attempts_state_ck";--> statement-breakpoint
ALTER TABLE "auto_attempts" ADD CONSTRAINT "auto_attempts_state_ck" CHECK ("auto_attempts"."state" in ('issued', 'bundle_served', 'permit_issued', 'submit_intent', 'settled', 'expired'));--> statement-breakpoint
CREATE UNIQUE INDEX "auto_attempts_open_key" ON "auto_attempts" USING btree ("application_id") WHERE "auto_attempts"."state" in ('issued', 'bundle_served', 'permit_issued', 'submit_intent');--> statement-breakpoint
CREATE UNIQUE INDEX "auto_attempts_extension_active_key" ON "auto_attempts" USING btree ("user_id") WHERE "auto_attempts"."channel" = 'extension' AND "auto_attempts"."state" in ('issued', 'bundle_served', 'permit_issued', 'submit_intent');--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_auto_attempts_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."user_id" IS DISTINCT FROM OLD."user_id"
     OR NEW."application_id" IS DISTINCT FROM OLD."application_id"
     OR NEW."token_hash" IS DISTINCT FROM OLD."token_hash"
     OR NEW."target_host" IS DISTINCT FROM OLD."target_host"
     OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
     OR NEW."channel" IS DISTINCT FROM OLD."channel"
     OR NEW."pairing_id" IS DISTINCT FROM OLD."pairing_id" THEN
    RAISE EXCEPTION 'auto_attempts identity columns are immutable (T-409)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."state" IS DISTINCT FROM OLD."state" AND NOT (
       (OLD."state" = 'issued' AND NEW."state" IN ('bundle_served', 'expired'))
    OR (OLD."state" = 'bundle_served' AND NEW."state" IN ('settled', 'expired'))
    OR (OLD."state" = 'bundle_served' AND NEW."state" = 'submit_intent' AND OLD."channel" = 'runner')
    OR (OLD."state" = 'bundle_served' AND NEW."state" = 'permit_issued' AND OLD."channel" = 'extension')
    OR (OLD."state" = 'permit_issued' AND NEW."state" IN ('submit_intent', 'settled', 'expired'))
    OR (OLD."state" = 'submit_intent' AND NEW."state" = 'settled')
  ) THEN
    RAISE EXCEPTION 'auto_attempts cannot move from % to % (%)', OLD."state", NEW."state", OLD."channel"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The permit is what lets a browser click, so its state decides, not the caller's order of calls.
  -- Separate statements: a role that only closes attempts needs no right on send_permits.
  IF OLD."state" = 'bundle_served' AND NEW."state" = 'permit_issued' THEN
    IF NOT EXISTS (SELECT 1 FROM "send_permits" p WHERE p."attempt_id" = OLD."id"
                     AND p."state" = 'issued' AND p."expires_at" > clock_timestamp()) THEN
      RAISE EXCEPTION 'attempt has no live send permit (T-957)' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD."state" = 'permit_issued' AND NEW."state" = 'submit_intent' THEN
    IF NOT EXISTS (SELECT 1 FROM "send_permits" p WHERE p."attempt_id" = OLD."id" AND p."state" = 'used') THEN
      RAISE EXCEPTION 'attempt has no used send permit (T-957)' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD."state" IN ('settled', 'expired') THEN
    RAISE EXCEPTION 'auto_attempts % is final', OLD."state" USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD."submit_intent_at" IS NOT NULL AND NEW."submit_intent_at" IS DISTINCT FROM OLD."submit_intent_at" THEN
    RAISE EXCEPTION 'submit_intent_at is write-once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
-- The API claims an extension attempt for the signed-in person. It can never write a runner row,
-- and only for an application of that person.
GRANT INSERT ON "auto_attempts" TO autopilot_app;--> statement-breakpoint
-- A trigger and not a second policy: each user table keeps one policy per role. It runs as the
-- caller, so row security applies inside it; a login that row security does not bind (the migration
-- login, test seeds) is left alone.
CREATE FUNCTION app_auto_attempts_app_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF row_security_active('public.auto_attempts') AND pg_has_role(current_user, 'autopilot_app', 'USAGE') AND NOT coalesce(
       NEW."channel" = 'extension' AND NEW."state" = 'issued'
       AND EXISTS (SELECT 1 FROM "applications" a WHERE a."id" = NEW."application_id" AND a."user_id" = app_current_user_id()), false) THEN
    RAISE EXCEPTION 'the API makes only an extension attempt, for the person''s own application (T-957)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "auto_attempts_app_insert" BEFORE INSERT ON "auto_attempts" FOR EACH ROW EXECUTE FUNCTION app_auto_attempts_app_insert();--> statement-breakpoint
GRANT SELECT ("channel") ON "auto_attempts" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("channel", "pairing_id") ON "auto_attempts" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."channel" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_attempts"."pairing_id" IS 'class=S1 flags=';--> statement-breakpoint
CREATE TABLE "send_permits" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"pairing_id" uuid NOT NULL,
	"permit_hash" text NOT NULL,
	"target_host" text NOT NULL,
	"path_prefix" text NOT NULL,
	"env" text NOT NULL,
	"check_class" text NOT NULL,
	"state" text DEFAULT 'issued' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "send_permits_hash_ck" CHECK ("send_permits"."permit_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "send_permits_state_ck" CHECK ("send_permits"."state" in ('issued', 'used', 'revoked', 'expired')),
	CONSTRAINT "send_permits_check_class_ck" CHECK ("send_permits"."check_class" in ('none', 'passive')),
	CONSTRAINT "send_permits_used_ck" CHECK (("send_permits"."state" = 'used') = ("send_permits"."used_at" is not null)),
	CONSTRAINT "send_permits_life_ck" CHECK ("send_permits"."expires_at" <= "send_permits"."created_at" + interval '60 seconds')
);
--> statement-breakpoint
ALTER TABLE "send_permits" ADD CONSTRAINT "send_permits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_permits" ADD CONSTRAINT "send_permits_attempt_id_auto_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."auto_attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "send_permits_user_id_idx" ON "send_permits" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "send_permits_attempt_idx" ON "send_permits" USING btree ("attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "send_permits_issued_key" ON "send_permits" USING btree ("attempt_id") WHERE "send_permits"."state" = 'issued';--> statement-breakpoint
CREATE TRIGGER "send_permits_set_updated_at" BEFORE UPDATE ON "send_permits" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE FUNCTION app_send_permits_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."user_id" IS DISTINCT FROM OLD."user_id"
     OR NEW."attempt_id" IS DISTINCT FROM OLD."attempt_id"
     OR NEW."pairing_id" IS DISTINCT FROM OLD."pairing_id"
     OR NEW."permit_hash" IS DISTINCT FROM OLD."permit_hash"
     OR NEW."target_host" IS DISTINCT FROM OLD."target_host"
     OR NEW."path_prefix" IS DISTINCT FROM OLD."path_prefix"
     OR NEW."env" IS DISTINCT FROM OLD."env"
     OR NEW."check_class" IS DISTINCT FROM OLD."check_class"
     OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'a send permit is immutable (T-957)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- Single use: only an issued permit changes, and only to a final state.
  IF OLD."state" <> 'issued' THEN
    RAISE EXCEPTION 'send permit % is final', OLD."state" USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."state" = 'used' AND OLD."expires_at" <= clock_timestamp() THEN
    RAISE EXCEPTION 'the send permit has run out (T-957)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "send_permits_guard" BEFORE UPDATE ON "send_permits" FOR EACH ROW EXECUTE FUNCTION app_send_permits_guard();--> statement-breakpoint
ALTER TABLE "send_permits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_permits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "send_permits_user_isolation" ON "send_permits" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
-- What the API may write: an unused permit, made now, for at most 60 seconds, for this person's own
-- extension attempt in the same browser, on the attempt's own host, with its bundle served.
CREATE FUNCTION app_send_permits_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF row_security_active('public.send_permits') AND NOT coalesce(
       NEW."state" = 'issued' AND NEW."used_at" IS NULL
       AND NEW."created_at" = now() AND NEW."expires_at" > now() AND NEW."expires_at" <= now() + interval '60 seconds'
       AND EXISTS (SELECT 1 FROM "auto_attempts" a
                    WHERE a."id" = NEW."attempt_id" AND a."user_id" = NEW."user_id" AND a."user_id" = app_current_user_id()
                      AND a."channel" = 'extension' AND a."state" = 'bundle_served' AND a."expires_at" > now()
                      AND a."pairing_id" = NEW."pairing_id" AND a."target_host" = NEW."target_host"), false) THEN
    RAISE EXCEPTION 'a send permit starts unused, for the person''s own served attempt (T-957)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "send_permits_insert" BEFORE INSERT ON "send_permits" FOR EACH ROW EXECUTE FUNCTION app_send_permits_insert();--> statement-breakpoint
GRANT SELECT ON "send_permits" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT INSERT ON "send_permits" TO autopilot_app;--> statement-breakpoint
GRANT UPDATE ("state", "used_at") ON "send_permits" TO autopilot_app, autopilot_worker;--> statement-breakpoint
-- Every S0 and S1 column, by the register's rule; never the hash.
GRANT SELECT ("id", "user_id", "attempt_id", "pairing_id", "target_host", "path_prefix", "env", "check_class", "state", "expires_at", "used_at", "created_at", "updated_at") ON "send_permits" TO autopilot_analytics;--> statement-breakpoint
-- The run recorder reads the used permit's check class, only while its gate is open.
GRANT SELECT ("attempt_id", "state", "check_class") ON "send_permits" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "send_permits_send_pilot_gate" ON "send_permits" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_pilot', true) = 'on');--> statement-breakpoint
COMMENT ON TABLE "send_permits" IS 'owner=user item=T-957';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."attempt_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."pairing_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."permit_hash" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."target_host" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."path_prefix" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."env" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."check_class" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."used_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_permits"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- The run recorder: the route is the attempt's own channel, and an extension run takes its check
-- class from the permit it used, so an extension run never completes the runner's record.
CREATE OR REPLACE FUNCTION app_record_pilot_run(p_attempt uuid, p_verdict text, p_check_class text, p_staff uuid, p_trace text)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
AS $$
DECLARE
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_att record;
  v_ats text;
  v_on_page boolean;
  v_by_email boolean;
  v_verdict text;
  v_since timestamptz;
  v_check text := p_check_class;
  v_permit text;
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  IF p_verdict IS NOT NULL AND p_verdict NOT IN ('wrong_submit', 'unclear', 'check_mishandled') THEN
    RAISE EXCEPTION 'a watcher records only wrong_submit, unclear or check_mishandled' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_check_class IS NOT NULL AND p_check_class NOT IN ('none', 'passive', 'interactive') THEN
    RAISE EXCEPTION 'unknown check class' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'no pilot owner is set' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.send_pilot', 'on', true);
  SELECT "id", "user_id", "application_id", "target_host", "state", "result", "settled_at", "submit_intent_at", "channel"
    INTO v_att FROM "auto_attempts" WHERE "id" = p_attempt AND "user_id" = v_owner;
  IF NOT FOUND THEN
    PERFORM set_config('app.send_pilot', '', true);
    RAISE EXCEPTION 'not an attempt of the pilot owner' USING ERRCODE = 'check_violation';
  END IF;
  v_ats := app_send_ats_of_host(v_att."target_host");
  -- The extension's click used a permit, which holds the check class the server saw (T-957).
  IF v_att."channel" = 'extension' THEN
    SELECT p."check_class" INTO v_permit FROM "send_permits" p WHERE p."attempt_id" = p_attempt AND p."state" = 'used';
    v_check := coalesce(v_permit, p_check_class);
  END IF;
  v_on_page := v_att."state" = 'settled' AND v_att."result" ->> 'outcome' = 'submitted';
  v_by_email := v_on_page AND EXISTS (
    SELECT 1 FROM "email_events" e
     WHERE e."user_id" = v_owner AND e."linked_application_id" = v_att."application_id"
       AND e."category" IN ('auto_ack', 'interview_scheduling', 'assessment_action', 'rejection')
       AND e."received_at" BETWEEN v_att."settled_at" - interval '1 hour' AND v_att."settled_at" + interval '72 hours');
  PERFORM set_config('app.send_pilot', '', true);
  IF v_ats IS NULL THEN
    RAISE EXCEPTION 'the attempt is not on a supported hiring system' USING ERRCODE = 'check_violation';
  END IF;
  v_verdict := coalesce(p_verdict, 'ok');
  IF v_verdict = 'ok' AND v_att."channel" = 'extension' AND v_permit IS NULL THEN
    RAISE EXCEPTION 'an extension run without a used permit is never ok' USING ERRCODE = 'check_violation';
  END IF;
  IF v_verdict = 'ok' AND NOT (v_on_page AND v_by_email) THEN
    RAISE EXCEPTION 'not confirmed by the page and an employer email' USING ERRCODE = 'check_violation';
  END IF;
  -- An ok run counts only for a click made after the route's last close and after this user became
  -- the owner: an attempt that ran on the code that caused a close never helps re-open it.
  v_since := greatest(
    (SELECT "closed_at" FROM "send_routes" WHERE "ats" = v_ats AND "route" = v_att."channel"),
    (SELECT "set_at" FROM "send_pilot_owner"));
  IF v_verdict = 'ok' AND (v_att."submit_intent_at" IS NULL OR v_att."submit_intent_at" <= v_since) THEN
    RAISE EXCEPTION 'the attempt ran before the last close or before this owner was set' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "send_pilot_runs" ("ats", "route", "attempt_id", "pilot_user_id", "verdict", "check_class",
                                 "confirmed_on_page", "confirmed_by_email", "recorded_by", "trace_id")
    VALUES (v_ats, v_att."channel", p_attempt, v_owner, v_verdict, v_check, v_on_page, v_by_email,
            'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.run_recorded', 'auto_attempt', p_attempt::text, v_verdict, p_trace);
  RETURN v_verdict;
END $$;
--> statement-breakpoint
-- The send path's own bad verdicts, recorded on the attempt's own route.
CREATE OR REPLACE FUNCTION app_pilot_flag_attempt(p_attempt uuid, p_verdict text, p_trace text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_host text;
  v_route text;
BEGIN
  IF p_verdict IS NULL OR p_verdict NOT IN ('wrong_submit', 'unclear', 'check_mishandled') THEN
    RAISE EXCEPTION 'only a bad verdict is flagged' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_trace IS NULL OR p_trace !~ '^[A-Za-z0-9:._-]{1,128}$' THEN
    RAISE EXCEPTION 'invalid trace id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_user IS NULL OR v_owner IS NULL OR v_user <> v_owner THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.send_pilot', 'on', true);
  SELECT "target_host", "channel" INTO v_host, v_route FROM "auto_attempts" WHERE "id" = p_attempt AND "user_id" = v_user;
  PERFORM set_config('app.send_pilot', '', true);
  IF v_host IS NULL OR app_send_ats_of_host(v_host) IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO "send_pilot_runs" ("ats", "route", "attempt_id", "pilot_user_id", "verdict",
                                 "confirmed_on_page", "confirmed_by_email", "recorded_by", "trace_id")
    VALUES (app_send_ats_of_host(v_host), v_route, p_attempt, v_user, p_verdict, false, false, 'system:send_pilot', p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'system:send_pilot', 'send_pilot.run_recorded', 'auto_attempt', p_attempt::text, p_verdict, p_trace);
  RETURN true;
END $$;
--> statement-breakpoint
-- The daily window: each route measures the sends of its own channel.
CREATE OR REPLACE FUNCTION app_send_route_window(p_ats text, p_route text, p_as_of timestamptz)
  RETURNS TABLE (audience text, window_start timestamptz, window_end timestamptz,
                 n_auto integer, confirmed_auto integer, n_hand integer, confirmed_hand integer,
                 fit_auto double precision[], fit_hand double precision[], incident text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
AS $$
DECLARE
  v_closed timestamptz;
  v_start timestamptz;
  v_end timestamptz;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'send_health' THEN
    RAISE EXCEPTION 'the route health read needs system scope send_health and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app_send_check_ats_route(p_ats, p_route);
  IF p_as_of IS NULL OR p_as_of > now() + interval '5 minutes' OR p_as_of < now() - interval '2 days' THEN
    RAISE EXCEPTION 'as_of must be about now' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT r."audience", r."closed_at" INTO audience, v_closed FROM "send_routes" r WHERE r."ats" = p_ats AND r."route" = p_route;
  v_end := p_as_of - interval '72 hours';
  v_start := greatest(p_as_of - interval '28 days', coalesce(v_closed, '-infinity'));
  window_start := least(v_start, v_end);
  window_end := v_end;
  PERFORM set_config('app.send_health', 'on', true);
  WITH auto_sends AS (
    SELECT a."user_id", a."application_id", a."settled_at" AS sent_at, ap."match_id"
      FROM "auto_attempts" a JOIN "applications" ap ON ap."id" = a."application_id"
     WHERE a."channel" = p_route AND ap."ats" = p_ats
       AND a."state" = 'settled' AND a."result" ->> 'outcome' = 'submitted'
       AND a."settled_at" >= v_start AND a."settled_at" < v_end
  ), hand_sends AS (
    SELECT ap."user_id", ap."id" AS application_id, ap."submitted_at" AS sent_at, ap."match_id"
      FROM "applications" ap
     WHERE ap."ats" = p_ats AND ap."lane" IN ('one_tap', 'manual')
       AND ap."submitted_at" >= v_start AND ap."submitted_at" < v_end
       AND NOT EXISTS (SELECT 1 FROM "auto_attempts" a WHERE a."application_id" = ap."id"
                         AND a."state" = 'settled' AND a."result" ->> 'outcome' = 'submitted')
  ), sends AS (
    SELECT 'auto' AS arm, s.* FROM auto_sends s UNION ALL SELECT 'hand' AS arm, s.* FROM hand_sends s
  ), measured AS (
    SELECT s.arm, m."score",
           EXISTS (SELECT 1 FROM "email_events" e
                    WHERE e."user_id" = s."user_id" AND e."linked_application_id" = s."application_id"
                      AND e."category" IN ('auto_ack', 'interview_scheduling', 'assessment_action', 'rejection')
                      AND e."received_at" BETWEEN s.sent_at - interval '1 hour' AND s.sent_at + interval '72 hours') AS confirmed
      FROM sends s
      LEFT JOIN "matches" m ON m."id" = s."match_id"
     WHERE EXISTS (SELECT 1 FROM "gmail_connections" g WHERE g."user_id" = s."user_id" AND g."status" = 'active')
  )
  SELECT count(*) FILTER (WHERE arm = 'auto')::integer,
         count(*) FILTER (WHERE arm = 'auto' AND confirmed)::integer,
         count(*) FILTER (WHERE arm = 'hand')::integer,
         count(*) FILTER (WHERE arm = 'hand' AND confirmed)::integer,
         percentile_cont(ARRAY[0.25, 0.5, 0.75]) WITHIN GROUP (ORDER BY "score") FILTER (WHERE arm = 'auto'),
         percentile_cont(ARRAY[0.25, 0.5, 0.75]) WITHIN GROUP (ORDER BY "score") FILTER (WHERE arm = 'hand')
    INTO n_auto, confirmed_auto, n_hand, confirmed_hand, fit_auto, fit_hand
    FROM measured;
  -- Immediate trips (D7), counted since the route's last close and up to now, not only in the window.
  incident := CASE
    WHEN EXISTS (
      SELECT 1 FROM "auto_attempts" a JOIN "applications" ap ON ap."id" = a."application_id"
       WHERE ap."ats" = p_ats AND a."channel" = p_route AND a."settled_at" > coalesce(v_closed, '-infinity')
         AND coalesce(a."result" -> 'reasons', '[]'::jsonb) ? 'submit_without_intent')
      THEN 'submit_without_intent'
    WHEN EXISTS (
      SELECT 1 FROM "auto_attempts" a JOIN "applications" ap ON ap."id" = a."application_id"
       WHERE ap."ats" = p_ats AND ap."job_id" IS NOT NULL AND a."settled_at" > coalesce(v_closed, '-infinity')
         AND a."state" = 'settled' AND a."result" ->> 'outcome' = 'submitted'
       GROUP BY a."user_id", ap."job_id"
      HAVING count(DISTINCT a."application_id") > 1 AND bool_or(a."channel" = p_route))
      THEN 'duplicate_send'
    WHEN EXISTS (
      SELECT 1 FROM "send_pilot_runs" r
       WHERE r."ats" = p_ats AND r."route" = p_route AND r."verdict" = 'check_mishandled'
         AND r."recorded_at" > coalesce(v_closed, '-infinity'))
      THEN 'check_mishandled'
  END;
  PERFORM set_config('app.send_health', '', true);
  RETURN NEXT;
END $$;
--> statement-breakpoint
-- Closing either route queues the step that looks at the user's queued sends. The step moves an
-- application only when no route is left for it, and burns the unused permits.
CREATE OR REPLACE FUNCTION app_close_send_route(p_ats text, p_route text, p_reason text, p_actor text, p_trace text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
AS $$
DECLARE
  v_was text;
  v_closed timestamptz;
  v_parent text;
BEGIN
  PERFORM app_send_check_ats_route(p_ats, p_route);
  IF p_reason IS NULL OR p_reason NOT IN ('confirmations_dropped', 'submit_without_intent', 'duplicate_send', 'check_mishandled', 'operator') THEN
    RAISE EXCEPTION 'unknown close reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_actor IS NULL OR p_actor !~ '^(system:send_pilot|support:[0-9a-f-]{36})$' THEN
    RAISE EXCEPTION 'invalid actor' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_trace IS NULL OR p_trace !~ '^[A-Za-z0-9:._-]{1,128}$' THEN
    RAISE EXCEPTION 'invalid trace id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT "audience" INTO v_was FROM "send_routes" WHERE "ats" = p_ats AND "route" = p_route FOR UPDATE;
  UPDATE "send_routes"
     SET "audience" = 'nobody', "passive_checks" = false, "closed_reason" = p_reason,
         "closed_at" = clock_timestamp(), "changed_at" = now(), "changed_by" = p_actor, "trace_id" = p_trace
   WHERE "ats" = p_ats AND "route" = p_route
  RETURNING "closed_at" INTO v_closed;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, p_actor, 'send_route.closed', 'send_route', p_ats || ':' || p_route || '=nobody', p_reason, p_trace);
  IF v_was IS DISTINCT FROM 'nobody' THEN
    -- The step joins this trace when the id is a W3C one; the span id is derived, never random.
    IF p_trace ~ '^[0-9a-f]{32}$' THEN
      v_parent := '00-' || p_trace || '-' || substr(md5(p_trace || p_ats || CASE WHEN p_route = 'runner' THEN '' ELSE p_route END), 1, 16) || '-01';
    END IF;
    PERFORM set_config('app.send_health', 'on', true);
    INSERT INTO "outbox" ("user_id", "topic", "payload", "idempotency_key", "status")
      SELECT q."user_id", 'send_route.closed',
             jsonb_strip_nulls(jsonb_build_object(
               'userId', q."user_id", 'ats', p_ats,
               'trace', CASE WHEN v_parent IS NOT NULL THEN jsonb_build_object('traceparent', v_parent) END)),
             'send_route.closed:' || p_ats || CASE WHEN p_route = 'runner' THEN '' ELSE '.' || p_route END || ':' || q."user_id"::text || ':' || to_char(v_closed AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS.US'),
             'pending'
        FROM (SELECT DISTINCT a."user_id" FROM "applications" a
               WHERE a."ats" = p_ats AND a."state" = 'auto_ready') q
      ON CONFLICT ("idempotency_key") DO NOTHING;
    PERFORM set_config('app.send_health', '', true);
  END IF;
END $$;
--> statement-breakpoint
-- The sweeper's listing: extension attempts that clicked (submit_intent) or never went on, and have
-- been silent. It returns ids only, needs system scope extension_sends with no user, and reads through
-- the send-health gate's SELECT-only policy. The age is clamped to at least 15 minutes, the attempt's
-- own life: an attempt that is still allowed to click is never listed.
CREATE FUNCTION app_silent_extension_attempts(p_age_minutes integer, p_limit integer)
  RETURNS TABLE (user_id uuid, attempt_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
AS $$
#variable_conflict use_column
DECLARE
  v_age interval := make_interval(mins => GREATEST(COALESCE(p_age_minutes, 15), 15));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000);
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'extension_sends' THEN
    RAISE EXCEPTION 'the silent attempt listing needs system scope extension_sends and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.send_health', 'on', true);
  RETURN QUERY
    SELECT a."user_id", a."id" FROM "auto_attempts" a
     WHERE a."channel" = 'extension'
       AND ((a."state" = 'submit_intent' AND a."submit_intent_at" < now() - v_age)
         OR (a."state" IN ('issued', 'bundle_served', 'permit_issued') AND a."expires_at" < now()))
     ORDER BY a."expires_at", a."id"
     LIMIT v_limit;
  PERFORM set_config('app.send_health', '', true);
END $$;
--> statement-breakpoint
GRANT SELECT ("expires_at") ON "auto_attempts" TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION app_silent_extension_attempts(integer, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_silent_extension_attempts(integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_silent_extension_attempts(integer, integer) TO autopilot_worker;--> statement-breakpoint
SELECT app_breakglass_cover();
