-- T-959 part 2b (docs/design/T-959.md, watchdog condition on #798): a route whose daily health
-- check has stopped is held, and the health record checks the worker's arithmetic.
--
-- 1. app_send_route_allows answers no for an open route (owner or everyone) when no
--    send_route_health row was recorded for it in the last 48 hours, unless the route itself was
--    changed (opened or widened) in that time. This is a hold, not a close: send_routes is not
--    written, the pilot record stays, and the next good daily row lifts it. Only a recorded row
--    counts, and the job writes nothing for a route it failed on.
-- 2. app_record_route_health recomputes the one-sided 99% upper bound from its own recount and
--    refuses (23514) a p_upper given that differs from it, or any decision but close when both arms have
--    at least 100 sends and the bound is below -0.05. A worker bug cannot skip a close.
--
-- Constants match packages/core/src/policy/route-health.ts (route-hold.int.test.ts checks both).
CREATE OR REPLACE FUNCTION app_send_route_allows(p_ats text, p_route text)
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
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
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
  -- The monitor hold: an open route needs a health row, or a change of its own, in the last 48 h.
  IF coalesce(v_ok, false) AND v_row."changed_at" < now() - interval '48 hours' AND NOT EXISTS (
       SELECT 1 FROM "send_route_health" h
        WHERE h."ats" = p_ats AND h."route" = p_route AND h."recorded_at" >= now() - interval '48 hours') THEN
    v_ok := false;
  END IF;
  "allowed" := coalesce(v_ok, false);
  "passive_checks" := "allowed" AND v_row."passive_checks";
  RETURN NEXT;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_record_route_health(p_ats text, p_route text, p_as_of timestamptz, p_decision text,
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
  v_pa double precision;
  v_ph double precision;
  v_upper double precision;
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
  -- The bound, from this recount (core/policy/route-health.ts upperBoundOfDrop, z = 2.326).
  IF w.n_auto > 0 AND w.n_hand > 0 THEN
    v_pa := w.confirmed_auto::double precision / w.n_auto;
    v_ph := w.confirmed_hand::double precision / w.n_hand;
    v_upper := v_pa - v_ph + 2.326 * sqrt(v_pa * (1 - v_pa) / w.n_auto + v_ph * (1 - v_ph) / w.n_hand);
  END IF;
  -- A caller may leave the bound out (insufficient_sample); one it gives must be this one.
  IF p_upper IS NOT NULL AND (v_upper IS NULL OR abs(v_upper - p_upper) > 1e-9) THEN
    RAISE EXCEPTION 'upper bound % does not match the recount', p_upper USING ERRCODE = 'check_violation';
  END IF;
  IF w.audience <> 'nobody' AND w.n_auto >= 100 AND w.n_hand >= 100 AND v_upper < -0.05 AND p_decision <> 'close' THEN
    RAISE EXCEPTION 'confirmations dropped below the margin, which must close the route' USING ERRCODE = 'check_violation';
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
-- 3. Closing the runner route queues one 'send_route.closed' outbox row per user with a queued
--    automatic send on that system, in the close's own transaction (design D9). The worker step
--    moves those applications to one click through the state machine and sends the notice. Only
--    the applications' user, system and state are read, only while app.send_health is on, and the
--    gate inserts that topic only. The extension route's queue is T-957's (auto_attempts.channel).
GRANT SELECT ("state") ON "applications" TO autopilot_migrator;--> statement-breakpoint
GRANT INSERT ("user_id", "topic", "payload", "idempotency_key", "status") ON "outbox" TO autopilot_migrator;--> statement-breakpoint
-- ON CONFLICT checks the row against SELECT policies too: only this topic, only with the gate on.
CREATE POLICY "outbox_send_route_closed" ON "outbox" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on' AND "topic" = 'send_route.closed');--> statement-breakpoint
CREATE POLICY "outbox_send_route_closed_insert" ON "outbox" FOR INSERT TO autopilot_migrator
  WITH CHECK (current_setting('app.send_health', true) = 'on'
              AND "topic" = 'send_route.closed' AND "status" = 'pending');--> statement-breakpoint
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
  IF p_route = 'runner' AND v_was IS DISTINCT FROM 'nobody' THEN
    -- The step joins this trace when the id is a W3C one; the span id is derived, never random.
    IF p_trace ~ '^[0-9a-f]{32}$' THEN
      v_parent := '00-' || p_trace || '-' || substr(md5(p_trace || p_ats), 1, 16) || '-01';
    END IF;
    PERFORM set_config('app.send_health', 'on', true);
    INSERT INTO "outbox" ("user_id", "topic", "payload", "idempotency_key", "status")
      SELECT q."user_id", 'send_route.closed',
             jsonb_strip_nulls(jsonb_build_object(
               'userId', q."user_id", 'ats', p_ats,
               'trace', CASE WHEN v_parent IS NOT NULL THEN jsonb_build_object('traceparent', v_parent) END)),
             'send_route.closed:' || p_ats || ':' || q."user_id"::text || ':' || to_char(v_closed AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS.US'),
             'pending'
        FROM (SELECT DISTINCT a."user_id" FROM "applications" a
               WHERE a."ats" = p_ats AND a."state" = 'auto_ready') q
      ON CONFLICT ("idempotency_key") DO NOTHING;
    PERFORM set_config('app.send_health', '', true);
  END IF;
END $$;
