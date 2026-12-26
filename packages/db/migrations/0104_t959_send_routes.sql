-- T-959 part 1 (docs/design/T-959.md): who may send automatically, per hiring system and route.
--
--   * send_routes: one row per (ats, route), seeded at `nobody`. No role reads or writes it
--     directly. The send path asks app_send_route_allows(); only definers change it.
--   * The pilot owner (send_pilot_owner), the census, watched runs, reviews and the deployed commit
--     are evidence tables that only definers write. No migration, seed or fixture writes them
--     (grep test in send-routes.test.ts).
--   * Opening to `everyone` is refused unless send_route_record_complete() holds in the same call.
--     That function counts only the current owner's runs and only rows recorded after the route's
--     last close. It needs at least 5 passive-check runs before passive checks open to everyone, and
--     a review on the deployed commit after the 20th run.
--   * A new gate, app.send_pilot, lets the run recorder read the owner's attempt and its linked
--     email. It is pinned on every definer function (last statement).
CREATE TABLE "send_routes" (
	"ats" text NOT NULL,
	"route" text NOT NULL,
	"audience" text DEFAULT 'nobody' NOT NULL,
	"passive_checks" boolean DEFAULT false NOT NULL,
	"closed_reason" text,
	"closed_at" timestamp with time zone,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_by" text DEFAULT 'migration' NOT NULL,
	"trace_id" text,
	CONSTRAINT "send_routes_pk" PRIMARY KEY ("ats", "route"),
	CONSTRAINT "send_routes_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby')),
	CONSTRAINT "send_routes_route_ck" CHECK ("route" in ('extension', 'runner')),
	CONSTRAINT "send_routes_audience_ck" CHECK ("audience" in ('nobody', 'owner', 'everyone')),
	CONSTRAINT "send_routes_passive_ck" CHECK ("audience" <> 'nobody' OR NOT "passive_checks"),
	CONSTRAINT "send_routes_closed_reason_ck" CHECK ("closed_reason" IS NULL OR "closed_reason" in
	  ('confirmations_dropped', 'submit_without_intent', 'duplicate_send', 'check_mishandled', 'owner_changed', 'operator'))
);
--> statement-breakpoint
INSERT INTO "send_routes" ("ats", "route")
  SELECT a, r FROM unnest(ARRAY['greenhouse', 'lever', 'ashby']) a, unnest(ARRAY['extension', 'runner']) r;
--> statement-breakpoint
CREATE TABLE "send_pilot_owner" (
	"singleton" boolean DEFAULT true NOT NULL,
	"pilot_user_id" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by" text NOT NULL,
	CONSTRAINT "send_pilot_owner_pk" PRIMARY KEY ("singleton"),
	CONSTRAINT "send_pilot_owner_singleton_ck" CHECK ("singleton")
);
--> statement-breakpoint
CREATE TABLE "send_pilot_census" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"ats" text NOT NULL,
	"report_sha256" text NOT NULL,
	"sample" integer NOT NULL,
	"measured_on" date NOT NULL,
	"recorded_by" text NOT NULL,
	"trace_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "send_pilot_census_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby')),
	CONSTRAINT "send_pilot_census_sha_ck" CHECK ("report_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "send_pilot_census_sample_ck" CHECK ("sample" > 0)
);
--> statement-breakpoint
CREATE TABLE "send_pilot_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"ats" text NOT NULL,
	"route" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"pilot_user_id" uuid NOT NULL,
	"verdict" text NOT NULL,
	"check_class" text,
	"confirmed_on_page" boolean NOT NULL,
	"confirmed_by_email" boolean NOT NULL,
	"recorded_by" text NOT NULL,
	"trace_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "send_pilot_runs_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby')),
	CONSTRAINT "send_pilot_runs_route_ck" CHECK ("route" in ('extension', 'runner')),
	CONSTRAINT "send_pilot_runs_verdict_ck" CHECK ("verdict" in ('ok', 'wrong_submit', 'unclear', 'check_mishandled')),
	CONSTRAINT "send_pilot_runs_check_class_ck" CHECK ("check_class" IS NULL OR "check_class" in ('none', 'passive', 'interactive')),
	CONSTRAINT "send_pilot_runs_ok_ck" CHECK ("verdict" <> 'ok' OR ("confirmed_on_page" AND "confirmed_by_email"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "send_pilot_runs_ok_once" ON "send_pilot_runs" ("attempt_id") WHERE "verdict" = 'ok';--> statement-breakpoint
CREATE INDEX "send_pilot_runs_route_idx" ON "send_pilot_runs" ("ats", "route", "recorded_at");--> statement-breakpoint
CREATE TABLE "send_pilot_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"ats" text NOT NULL,
	"route" text NOT NULL,
	"commit_sha" text NOT NULL,
	"reviewed_on" date NOT NULL,
	"recorded_by" text NOT NULL,
	"trace_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "send_pilot_reviews_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby')),
	CONSTRAINT "send_pilot_reviews_route_ck" CHECK ("route" in ('extension', 'runner')),
	CONSTRAINT "send_pilot_reviews_sha_ck" CHECK ("commit_sha" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
-- The commit the running services were built from. Only the migrate task writes it, after it
-- migrates, through app_set_deployed_commit (executable by the migrator alone).
CREATE TABLE "deploy_state" (
	"singleton" boolean DEFAULT true NOT NULL,
	"commit_sha" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deploy_state_pk" PRIMARY KEY ("singleton"),
	CONSTRAINT "deploy_state_singleton_ck" CHECK ("singleton"),
	CONSTRAINT "deploy_state_sha_ck" CHECK ("commit_sha" ~ '^[0-9a-f]{40}$')
);
--> statement-breakpoint
-- Evidence is append-only, also for the definers' own role.
CREATE FUNCTION app_send_pilot_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (T-959)', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER "send_pilot_census_append_only" BEFORE UPDATE OR DELETE ON "send_pilot_census" FOR EACH ROW EXECUTE FUNCTION app_send_pilot_append_only();--> statement-breakpoint
CREATE TRIGGER "send_pilot_runs_append_only" BEFORE UPDATE OR DELETE ON "send_pilot_runs" FOR EACH ROW EXECUTE FUNCTION app_send_pilot_append_only();--> statement-breakpoint
CREATE TRIGGER "send_pilot_reviews_append_only" BEFORE UPDATE OR DELETE ON "send_pilot_reviews" FOR EACH ROW EXECUTE FUNCTION app_send_pilot_append_only();--> statement-breakpoint
-- No role but the definers' owner touches these tables. RLS is on and forced as a second wall; the
-- only policies are for that owner.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['send_routes', 'send_pilot_owner', 'send_pilot_census', 'send_pilot_runs', 'send_pilot_reviews', 'deploy_state']
  LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO autopilot_migrator', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true)', t || '_definers', t);
  END LOOP;
END $$;
--> statement-breakpoint
-- A deploy that names no commit clears the record (app_set_deployed_commit(NULL)).
GRANT DELETE ON "deploy_state" TO autopilot_migrator;--> statement-breakpoint
-- The run recorder reads the owner's attempt and its linked employer email, only while its gate is open.
GRANT SELECT ("id", "user_id", "application_id", "target_host", "state", "result", "submit_intent_at", "settled_at") ON "auto_attempts" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "auto_attempts_send_pilot_gate" ON "auto_attempts" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_pilot', true) = 'on');
--> statement-breakpoint
CREATE POLICY "email_events_send_pilot_gate" ON "email_events" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_pilot', true) = 'on');
--> statement-breakpoint
CREATE POLICY "audit_events_send_pilot_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND ("actor" LIKE 'support:%' OR "actor" = 'system:send_pilot')
    AND "action" IN ('send_route.changed', 'send_route.closed', 'send_pilot.owner_changed',
                     'send_pilot.census_recorded', 'send_pilot.run_recorded', 'send_pilot.review_recorded'));
--> statement-breakpoint
-- The ATS of a live target host, or NULL.
CREATE FUNCTION app_send_ats_of_host(p_host text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN lower(p_host) = 'greenhouse.io' OR lower(p_host) LIKE '%.greenhouse.io' THEN 'greenhouse'
    WHEN lower(p_host) = 'lever.co' OR lower(p_host) LIKE '%.lever.co' THEN 'lever'
    WHEN lower(p_host) = 'ashbyhq.com' OR lower(p_host) LIKE '%.ashbyhq.com' THEN 'ashby'
  END
$$;
--> statement-breakpoint
CREATE FUNCTION app_send_check_ops(p_staff uuid, p_trace text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'ops_switch' THEN
    RAISE EXCEPTION 'ops_switch scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_staff IS NULL THEN
    RAISE EXCEPTION 'staff id required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_trace IS NULL OR p_trace !~ '^[A-Za-z0-9:._-]{1,128}$' THEN
    RAISE EXCEPTION 'invalid trace id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_send_check_ats_route(p_ats text, p_route text) RETURNS void
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_ats IS NULL OR p_ats NOT IN ('greenhouse', 'lever', 'ashby') THEN
    RAISE EXCEPTION 'unknown hiring system' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_route IS NULL OR p_route NOT IN ('extension', 'runner') THEN
    RAISE EXCEPTION 'unknown route' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END $$;
--> statement-breakpoint
-- True when a route's record is complete for opening to everyone (design D4, review conditions).
CREATE FUNCTION send_route_record_complete(p_ats text, p_route text, p_passive boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
DECLARE
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_since timestamptz;
  v_deployed text := (SELECT "commit_sha" FROM "deploy_state");
  v_runs integer;
  v_ok integer;
  v_passive integer;
  v_last timestamptz;
BEGIN
  PERFORM app_send_check_ats_route(p_ats, p_route);
  IF v_owner IS NULL OR v_deployed IS NULL THEN
    RETURN false;
  END IF;
  v_since := coalesce((SELECT "closed_at" FROM "send_routes" WHERE "ats" = p_ats AND "route" = p_route), '-infinity');
  -- 1. A census of this system, at most 90 days old, with at least 150 forms.
  IF NOT EXISTS (SELECT 1 FROM "send_pilot_census"
                  WHERE "ats" = p_ats AND "sample" >= 150 AND "measured_on" >= current_date - 90) THEN
    RETURN false;
  END IF;
  -- 2. The last 20 runs of the current owner since the last close are all ok.
  SELECT count(*), count(*) FILTER (WHERE "verdict" = 'ok'),
         count(*) FILTER (WHERE "verdict" = 'ok' AND "check_class" = 'passive'), max("recorded_at")
    INTO v_runs, v_ok, v_passive, v_last
    FROM (SELECT "verdict", "check_class", "recorded_at" FROM "send_pilot_runs"
           WHERE "ats" = p_ats AND "route" = p_route AND "pilot_user_id" = v_owner AND "recorded_at" > v_since
           ORDER BY "recorded_at" DESC, "id" DESC LIMIT 20) last20;
  IF v_runs < 20 OR v_ok < 20 THEN
    RETURN false;
  END IF;
  -- Passive checks open to everyone only after at least 5 of those runs met one.
  IF p_passive AND v_passive < 5 THEN
    RETURN false;
  END IF;
  -- 3. A review of this route on the deployed commit, recorded after the 20th run and the last close.
  RETURN EXISTS (SELECT 1 FROM "send_pilot_reviews"
                  WHERE "ats" = p_ats AND "route" = p_route AND "commit_sha" = v_deployed
                    AND "recorded_at" > v_last AND "recorded_at" > v_since);
END $$;
--> statement-breakpoint
CREATE FUNCTION app_set_send_route(p_ats text, p_route text, p_audience text, p_passive boolean, p_staff uuid, p_trace text)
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
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
DECLARE
  v_old "send_routes"%ROWTYPE;
  v_passive boolean := coalesce(p_passive, false) AND p_audience <> 'nobody';
  v_rank_old integer;
  v_rank_new integer;
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  PERFORM app_send_check_ats_route(p_ats, p_route);
  IF p_audience IS NULL OR p_audience NOT IN ('nobody', 'owner', 'everyone') THEN
    RAISE EXCEPTION 'unknown audience' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_old FROM "send_routes" WHERE "ats" = p_ats AND "route" = p_route FOR UPDATE;
  v_rank_old := array_position(ARRAY['nobody', 'owner', 'everyone'], v_old."audience");
  v_rank_new := array_position(ARRAY['nobody', 'owner', 'everyone'], p_audience);
  IF p_audience <> 'nobody' AND NOT EXISTS (SELECT 1 FROM "send_pilot_owner") THEN
    RAISE EXCEPTION 'no pilot owner is set' USING ERRCODE = 'check_violation';
  END IF;
  -- Widening to everyone, or turning passive checks on for everyone, needs the record in this call.
  IF p_audience = 'everyone' AND (v_rank_new > v_rank_old OR (v_passive AND NOT v_old."passive_checks"))
     AND NOT send_route_record_complete(p_ats, p_route, v_passive) THEN
    RAISE EXCEPTION 'the pilot record for % % is not complete', p_ats, p_route USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "send_routes"
     SET "audience" = p_audience, "passive_checks" = v_passive, "changed_at" = now(),
         "changed_by" = 'support:' || p_staff::text, "trace_id" = p_trace
   WHERE "ats" = p_ats AND "route" = p_route;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_route.changed', 'send_route',
            p_ats || ':' || p_route || '=' || p_audience || CASE WHEN v_passive THEN '+passive' ELSE '' END,
            CASE WHEN v_rank_new > v_rank_old OR (v_passive AND NOT v_old."passive_checks") THEN 'widen' ELSE 'narrow' END,
            p_trace);
END $$;
--> statement-breakpoint
-- Narrow only: the monitor (part 2) and an operator close a route to nobody with a reason. Runs and
-- reviews recorded before this moment no longer count toward a re-opening.
CREATE FUNCTION app_close_send_route(p_ats text, p_route text, p_reason text, p_actor text, p_trace text)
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
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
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
  UPDATE "send_routes"
     SET "audience" = 'nobody', "passive_checks" = false, "closed_reason" = p_reason,
         "closed_at" = clock_timestamp(), "changed_at" = now(), "changed_by" = p_actor, "trace_id" = p_trace
   WHERE "ats" = p_ats AND "route" = p_route;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, p_actor, 'send_route.closed', 'send_route', p_ats || ':' || p_route || '=nobody', p_reason, p_trace);
END $$;
--> statement-breakpoint
-- Setting or changing the owner closes every route open to the owner, so a swap cannot hand a live
-- owner pilot to someone else; the record counts only the current owner's runs.
CREATE FUNCTION app_set_send_pilot_owner(p_user uuid, p_staff uuid, p_trace text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
DECLARE
  v_old uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner" FOR UPDATE);
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'a user id is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_old IS NOT DISTINCT FROM p_user THEN
    RETURN;
  END IF;
  UPDATE "send_routes"
     SET "audience" = 'nobody', "passive_checks" = false, "closed_reason" = 'owner_changed',
         "closed_at" = clock_timestamp(), "changed_at" = now(), "changed_by" = 'support:' || p_staff::text,
         "trace_id" = p_trace
   WHERE "audience" = 'owner';
  INSERT INTO "send_pilot_owner" ("singleton", "pilot_user_id", "set_by")
    VALUES (true, p_user, 'support:' || p_staff::text)
    ON CONFLICT ("singleton") DO UPDATE SET "pilot_user_id" = EXCLUDED."pilot_user_id",
      "set_at" = now(), "set_by" = EXCLUDED."set_by";
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.owner_changed', 'send_pilot',
            coalesce(v_old::text, 'none') || '->' || p_user::text, 'pilot', p_trace);
END $$;
--> statement-breakpoint
CREATE FUNCTION app_record_pilot_census(p_ats text, p_sha text, p_sample integer, p_measured_on date, p_staff uuid, p_trace text)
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
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  PERFORM app_send_check_ats_route(p_ats, 'runner');
  IF p_measured_on IS NULL OR p_measured_on > current_date THEN
    RAISE EXCEPTION 'a census date in the past is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "send_pilot_census" ("ats", "report_sha256", "sample", "measured_on", "recorded_by", "trace_id")
    VALUES (p_ats, p_sha, p_sample, p_measured_on, 'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.census_recorded', 'send_pilot',
            p_ats || ':n=' || p_sample::text, 'pilot', p_trace);
END $$;
--> statement-breakpoint
-- A watched run. Without a verdict the run is recorded `ok` only when the attempt settled as
-- submitted and the linker matched an employer email to the application within 72 hours; otherwise
-- it is refused and nothing is written. A watcher may record only the three bad verdicts.
CREATE FUNCTION app_record_pilot_run(p_attempt uuid, p_verdict text, p_check_class text, p_staff uuid, p_trace text)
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
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
DECLARE
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_att record;
  v_ats text;
  v_on_page boolean;
  v_by_email boolean;
  v_verdict text;
  v_since timestamptz;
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
  SELECT "id", "user_id", "application_id", "target_host", "state", "result", "settled_at", "submit_intent_at"
    INTO v_att FROM "auto_attempts" WHERE "id" = p_attempt AND "user_id" = v_owner;
  IF NOT FOUND THEN
    PERFORM set_config('app.send_pilot', '', true);
    RAISE EXCEPTION 'not an attempt of the pilot owner' USING ERRCODE = 'check_violation';
  END IF;
  v_ats := app_send_ats_of_host(v_att."target_host");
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
  IF v_verdict = 'ok' AND NOT (v_on_page AND v_by_email) THEN
    RAISE EXCEPTION 'not confirmed by the page and an employer email' USING ERRCODE = 'check_violation';
  END IF;
  -- An ok run counts only for a click made after the route's last close and after this user became
  -- the owner: an attempt that ran on the code that caused a close never helps re-open it.
  v_since := greatest(
    (SELECT "closed_at" FROM "send_routes" WHERE "ats" = v_ats AND "route" = 'runner'),
    (SELECT "set_at" FROM "send_pilot_owner"));
  IF v_verdict = 'ok' AND (v_att."submit_intent_at" IS NULL OR v_att."submit_intent_at" <= v_since) THEN
    RAISE EXCEPTION 'the attempt ran before the last close or before this owner was set' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "send_pilot_runs" ("ats", "route", "attempt_id", "pilot_user_id", "verdict", "check_class",
                                 "confirmed_on_page", "confirmed_by_email", "recorded_by", "trace_id")
    VALUES (v_ats, 'runner', p_attempt, v_owner, v_verdict, p_check_class, v_on_page, v_by_email,
            'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.run_recorded', 'auto_attempt', p_attempt::text, v_verdict, p_trace);
  RETURN v_verdict;
END $$;
--> statement-breakpoint
-- The send path's own bad verdicts (an unclear result after the click, a submit without intent),
-- in the signed-in user's transaction. A no-op for anyone but the pilot owner. Never records `ok`.
CREATE FUNCTION app_pilot_flag_attempt(p_attempt uuid, p_verdict text, p_trace text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_host text;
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
  SELECT "target_host" INTO v_host FROM "auto_attempts" WHERE "id" = p_attempt AND "user_id" = v_user;
  PERFORM set_config('app.send_pilot', '', true);
  IF v_host IS NULL OR app_send_ats_of_host(v_host) IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO "send_pilot_runs" ("ats", "route", "attempt_id", "pilot_user_id", "verdict",
                                 "confirmed_on_page", "confirmed_by_email", "recorded_by", "trace_id")
    VALUES (app_send_ats_of_host(v_host), 'runner', p_attempt, v_user, p_verdict, false, false, 'system:send_pilot', p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'system:send_pilot', 'send_pilot.run_recorded', 'auto_attempt', p_attempt::text, p_verdict, p_trace);
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_record_pilot_review(p_ats text, p_route text, p_commit text, p_reviewed_on date, p_staff uuid, p_trace text)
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
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  PERFORM app_send_check_ats_route(p_ats, p_route);
  IF p_reviewed_on IS NULL OR p_reviewed_on > current_date THEN
    RAISE EXCEPTION 'a review date in the past is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "send_pilot_reviews" ("ats", "route", "commit_sha", "reviewed_on", "recorded_by", "trace_id")
    VALUES (p_ats, p_route, p_commit, p_reviewed_on, 'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.review_recorded', 'send_route',
            p_ats || ':' || p_route || '@' || p_commit, 'pilot', p_trace);
END $$;
--> statement-breakpoint
CREATE FUNCTION app_set_deployed_commit(p_commit text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
BEGIN
  -- A deploy that does not say what it runs leaves no commit: no review matches, nothing widens.
  IF p_commit IS NULL THEN
    DELETE FROM "deploy_state";
    RETURN;
  END IF;
  INSERT INTO "deploy_state" ("singleton", "commit_sha") VALUES (true, p_commit)
    ON CONFLICT ("singleton") DO UPDATE SET "commit_sha" = EXCLUDED."commit_sha", "set_at" = now();
END $$;
--> statement-breakpoint
-- Who may send on this system and route: the signed-in user's answer, with the passive-check flag.
-- A missing row answers nobody. The send path treats a throw as nobody.
CREATE FUNCTION app_send_route_allows(p_ats text, p_route text)
  RETURNS TABLE ("allowed" boolean, "passive_checks" boolean)
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_row "send_routes"%ROWTYPE;
  v_ok boolean;
BEGIN
  SELECT * INTO v_row FROM "send_routes" WHERE "ats" = p_ats AND "route" = p_route;
  v_ok := FOUND AND v_user IS NOT NULL AND (
    v_row."audience" = 'everyone' OR (v_row."audience" = 'owner' AND v_owner IS NOT NULL AND v_user = v_owner));
  "allowed" := coalesce(v_ok, false);
  "passive_checks" := "allowed" AND v_row."passive_checks";
  RETURN NEXT;
END $$;
--> statement-breakpoint
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'send_route_record_complete(text, text, boolean)',
    'app_set_send_route(text, text, text, boolean, uuid, text)',
    'app_close_send_route(text, text, text, text, text)',
    'app_set_send_pilot_owner(uuid, uuid, text)',
    'app_record_pilot_census(text, text, integer, date, uuid, text)',
    'app_record_pilot_run(uuid, text, text, uuid, text)',
    'app_pilot_flag_attempt(uuid, text, text)',
    'app_record_pilot_review(text, text, text, date, uuid, text)',
    'app_set_deployed_commit(text)',
    'app_send_route_allows(text, text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO autopilot_migrator', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
--> statement-breakpoint
-- Operators (role autopilot_ops, scope ops_switch) write the pilot; nothing else can.
GRANT EXECUTE ON FUNCTION send_route_record_complete(text, text, boolean) TO autopilot_ops;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_set_send_route(text, text, text, boolean, uuid, text) TO autopilot_ops;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_set_send_pilot_owner(uuid, uuid, text) TO autopilot_ops;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_pilot_census(text, text, integer, date, uuid, text) TO autopilot_ops;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_pilot_run(uuid, text, text, uuid, text) TO autopilot_ops;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_pilot_review(text, text, text, date, uuid, text) TO autopilot_ops;--> statement-breakpoint
-- Closing only narrows: operators and the workers' monitor (part 2).
GRANT EXECUTE ON FUNCTION app_close_send_route(text, text, text, text, text) TO autopilot_ops, autopilot_worker;--> statement-breakpoint
-- The send path (API and workers) reads and flags; app_set_deployed_commit stays the migrator's.
GRANT EXECUTE ON FUNCTION app_send_route_allows(text, text) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_pilot_flag_attempt(uuid, text, text) TO autopilot_app, autopilot_worker;--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."audience" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."passive_checks" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."closed_reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."closed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."changed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."changed_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_routes"."trace_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_owner"."singleton" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_owner"."pilot_user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_owner"."set_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_owner"."set_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."report_sha256" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."sample" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."measured_on" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."recorded_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."trace_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_census"."recorded_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."attempt_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."pilot_user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."verdict" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."check_class" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."confirmed_on_page" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."confirmed_by_email" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."recorded_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."trace_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_runs"."recorded_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."commit_sha" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."reviewed_on" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."recorded_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."trace_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_reviews"."recorded_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "deploy_state"."singleton" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "deploy_state"."commit_sha" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "deploy_state"."set_at" IS 'class=S0 flags=';--> statement-breakpoint
-- The new gate is pinned on every definer function (the run recorders open it on purpose in their bodies).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.send_pilot = ''''', r.fn);
  END LOOP;
END $$;
