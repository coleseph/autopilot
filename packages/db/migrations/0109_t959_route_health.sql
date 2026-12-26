-- T-959 part 2 (docs/design/T-959.md D7, D8, D9): the daily health measure for each hiring system
-- and send route. The worker runs under system scope send_health and no user. It reads one window
-- through app_send_route_window, and the pure rule decideRouteHealth (packages/core) decides. It then
-- records the day through app_record_route_health, which recounts the window itself, so a caller
-- cannot store numbers the database did not produce. A close goes through app_close_send_route
-- (narrow only). Nothing here widens a route.
--
-- The window reads other users' rows, so it opens a gate of its own (app.send_health) with
-- migrator-only, SELECT-only policies on exactly the columns it needs. It returns counts, fit
-- percentiles and one incident kind, never an id or a row.
CREATE TABLE "send_route_health" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ats" text NOT NULL,
	"route" text NOT NULL,
	"ran_on" date NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"n_auto" integer NOT NULL,
	"confirmed_auto" integer NOT NULL,
	"n_hand" integer NOT NULL,
	"confirmed_hand" integer NOT NULL,
	"incident" text,
	"decision" text NOT NULL,
	"reason" text,
	"upper_bound" double precision,
	"fit_auto_p25" double precision,
	"fit_auto_p50" double precision,
	"fit_auto_p75" double precision,
	"fit_hand_p25" double precision,
	"fit_hand_p50" double precision,
	"fit_hand_p75" double precision,
	"recorded_by" text NOT NULL,
	"trace_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "send_route_health_day_key" UNIQUE ("ats", "route", "ran_on"),
	CONSTRAINT "send_route_health_route_fk" FOREIGN KEY ("ats", "route") REFERENCES "send_routes" ("ats", "route"),
	CONSTRAINT "send_route_health_counts_ck" CHECK ("n_auto" >= 0 AND "n_hand" >= 0
	  AND "confirmed_auto" BETWEEN 0 AND "n_auto" AND "confirmed_hand" BETWEEN 0 AND "n_hand"),
	CONSTRAINT "send_route_health_incident_ck" CHECK ("incident" IS NULL OR "incident" in
	  ('submit_without_intent', 'duplicate_send', 'check_mishandled')),
	CONSTRAINT "send_route_health_decision_ck" CHECK ("decision" in ('close', 'no_change', 'insufficient_sample', 'already_closed')),
	CONSTRAINT "send_route_health_reason_ck" CHECK (("decision" = 'close') = ("reason" IS NOT NULL) AND ("reason" IS NULL OR "reason" in
	  ('confirmations_dropped', 'submit_without_intent', 'duplicate_send', 'check_mishandled'))),
	CONSTRAINT "send_route_health_window_ck" CHECK ("window_start" <= "window_end")
);
--> statement-breakpoint
CREATE TRIGGER "send_route_health_append_only" BEFORE UPDATE OR DELETE ON "send_route_health" FOR EACH ROW EXECUTE FUNCTION app_send_pilot_append_only();--> statement-breakpoint
REVOKE ALL ON "send_route_health" FROM PUBLIC;--> statement-breakpoint
ALTER TABLE "send_route_health" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_route_health" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "send_route_health" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "send_route_health_definers" ON "send_route_health" FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true);--> statement-breakpoint
-- The window's reads: SELECT only, the definers' owner only, only while app.send_health is on.
GRANT SELECT ("id", "user_id", "job_id", "match_id", "ats", "lane", "submitted_at") ON "applications" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("user_id", "status") ON "gmail_connections" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "score") ON "matches" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "applications_send_health_gate" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
CREATE POLICY "auto_attempts_send_health_gate" ON "auto_attempts" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
CREATE POLICY "email_events_send_health_gate" ON "email_events" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
CREATE POLICY "gmail_connections_send_health_gate" ON "gmail_connections" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
CREATE POLICY "matches_send_health_gate" ON "matches" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
-- One window: sends in the last 28 days that are at least 72 hours old, and never from before the
-- route's last close. Only users with Gmail connected count, in both arms (D7). The automatic arm is
-- the runner's settled, submitted attempts. The extension route has no automatic sends until T-957
-- gives attempts a channel, so its automatic arm is empty and it never concludes on the measure.
CREATE FUNCTION app_send_route_window(p_ats text, p_route text, p_as_of timestamptz)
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
     WHERE p_route = 'runner' AND ap."ats" = p_ats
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
    WHEN p_route = 'runner' AND EXISTS (
      SELECT 1 FROM "auto_attempts" a JOIN "applications" ap ON ap."id" = a."application_id"
       WHERE ap."ats" = p_ats AND a."settled_at" > coalesce(v_closed, '-infinity')
         AND coalesce(a."result" -> 'reasons', '[]'::jsonb) ? 'submit_without_intent')
      THEN 'submit_without_intent'
    WHEN p_route = 'runner' AND EXISTS (
      SELECT 1 FROM "auto_attempts" a JOIN "applications" ap ON ap."id" = a."application_id"
       WHERE ap."ats" = p_ats AND ap."job_id" IS NOT NULL AND a."settled_at" > coalesce(v_closed, '-infinity')
         AND a."state" = 'settled' AND a."result" ->> 'outcome' = 'submitted'
       GROUP BY a."user_id", ap."job_id" HAVING count(DISTINCT a."application_id") > 1)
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
-- Records one day for one route. The counts come from the window, read again here, not from the
-- caller. The caller's decision may only close a route or leave it alone. A day already recorded
-- is not recorded twice, and does not close twice.
CREATE FUNCTION app_record_route_health(p_ats text, p_route text, p_as_of timestamptz, p_decision text,
                                        p_reason text, p_upper double precision, p_trace text)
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
AS $$
DECLARE
  w record;
  v_decision text := p_decision;
  v_id uuid;
BEGIN
  IF p_trace IS NULL OR p_trace !~ '^[A-Za-z0-9:._-]{1,128}$' THEN
    RAISE EXCEPTION 'invalid trace id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('close', 'no_change', 'insufficient_sample') THEN
    RAISE EXCEPTION 'unknown decision' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO w FROM app_send_route_window(p_ats, p_route, p_as_of);
  -- The rule closes on an incident, so an incident the window found and the caller did not act on
  -- is refused rather than recorded as a healthy day.
  IF w.incident IS NOT NULL AND w.audience <> 'nobody' AND (p_decision <> 'close' OR p_reason IS DISTINCT FROM w.incident) THEN
    RAISE EXCEPTION 'the window has incident %, which must close the route', w.incident USING ERRCODE = 'check_violation';
  END IF;
  IF w.audience = 'nobody' THEN
    v_decision := 'already_closed';
  END IF;
  INSERT INTO "send_route_health" ("ats", "route", "ran_on", "window_start", "window_end",
                                   "n_auto", "confirmed_auto", "n_hand", "confirmed_hand", "incident",
                                   "decision", "reason", "upper_bound",
                                   "fit_auto_p25", "fit_auto_p50", "fit_auto_p75",
                                   "fit_hand_p25", "fit_hand_p50", "fit_hand_p75",
                                   "recorded_by", "trace_id")
    VALUES (p_ats, p_route, (p_as_of AT TIME ZONE 'UTC')::date, w.window_start, w.window_end,
            w.n_auto, w.confirmed_auto, w.n_hand, w.confirmed_hand, w.incident,
            v_decision, CASE WHEN v_decision = 'close' THEN p_reason END, p_upper,
            w.fit_auto[1], w.fit_auto[2], w.fit_auto[3], w.fit_hand[1], w.fit_hand[2], w.fit_hand[3],
            'system:send_pilot', p_trace)
    ON CONFLICT ("ats", "route", "ran_on") DO NOTHING
    RETURNING "id" INTO v_id;
  IF v_id IS NULL THEN
    RETURN 'already_recorded';
  END IF;
  IF v_decision = 'close' THEN
    PERFORM app_close_send_route(p_ats, p_route, p_reason, 'system:send_pilot', p_trace);
  END IF;
  RETURN v_decision;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_send_route_window(text, text, timestamptz) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION app_record_route_health(text, text, timestamptz, text, text, double precision, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_send_route_window(text, text, timestamptz) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_route_health(text, text, timestamptz, text, text, double precision, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_send_route_window(text, text, timestamptz) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_route_health(text, text, timestamptz, text, text, double precision, text) TO autopilot_worker;--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."ran_on" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."window_start" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."window_end" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."n_auto" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."confirmed_auto" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."n_hand" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."confirmed_hand" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."incident" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."decision" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."upper_bound" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."fit_auto_p25" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."fit_auto_p50" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."fit_auto_p75" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."fit_hand_p25" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."fit_hand_p50" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."fit_hand_p75" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."recorded_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."trace_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_route_health"."recorded_at" IS 'class=S0 flags=';--> statement-breakpoint
-- The new gate is pinned on every other definer function. The window opens it in its own body.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.send_health = ''''', r.fn);
  END LOOP;
END $$;
