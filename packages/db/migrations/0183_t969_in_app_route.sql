-- T-969 part 3a (docs/design/T-969.md D2, D4): a job an employer wrote in the app is placed like any
-- other job and has its own T-959 switch, `('autopilot', 'in_app')`. Expand only.
--
-- - send_routes accepts the new pair and gets its row, at `nobody` like every other route. The pair is
--   tied together: an in-app job goes no other way, and no outside system goes `in_app`.
-- - Opening it to everyone stays refused: the pilot record has no way yet to hold an in-app run.
-- - app_close_send_route also moves the queued in-app sends to one click (one word changed).
-- - app_in_app_job_terms: which terms version the employer of a listed in-app job accepted, for the
--   match stage. A number per job, nothing else about the employer.
--> statement-breakpoint
ALTER TABLE "send_routes" DROP CONSTRAINT "send_routes_ats_ck";
--> statement-breakpoint
ALTER TABLE "send_routes" DROP CONSTRAINT "send_routes_route_ck";
--> statement-breakpoint
ALTER TABLE "send_routes" ADD CONSTRAINT "send_routes_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby', 'autopilot'));
--> statement-breakpoint
ALTER TABLE "send_routes" ADD CONSTRAINT "send_routes_route_ck" CHECK ("route" in ('extension', 'runner', 'in_app') AND ("ats" = 'autopilot') = ("route" = 'in_app'));
--> statement-breakpoint
INSERT INTO "send_routes" ("ats", "route") VALUES ('autopilot', 'in_app');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_send_check_ats_route(p_ats text, p_route text) RETURNS void
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_ats IS NULL OR p_ats NOT IN ('greenhouse', 'lever', 'ashby', 'autopilot') THEN
    RAISE EXCEPTION 'unknown hiring system' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_route IS NULL OR p_route NOT IN ('extension', 'runner', 'in_app')
     OR (p_ats = 'autopilot') <> (p_route = 'in_app') THEN
    RAISE EXCEPTION 'unknown route' USING ERRCODE = 'invalid_parameter_value';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_close_send_route(p_ats text, p_route text, p_reason text, p_actor text, p_trace text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.employer_listing = ''
  SET app.in_app_delivery = ''
  SET app.org_unverified = ''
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
  IF p_route IN ('runner', 'in_app') AND v_was IS DISTINCT FROM 'nobody' THEN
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
--> statement-breakpoint
CREATE FUNCTION app_in_app_job_terms(p_jobs uuid[]) RETURNS TABLE (job_id uuid, terms_version integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.employer_listing = ''
  SET app.in_app_delivery = ''
  SET app.org_unverified = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.in_app_delivery', 'on', true);
  RETURN QUERY
    SELECT j.job_id, o.terms_version FROM employer_jobs j JOIN employer_orgs o ON o.id = j.org_id
     WHERE j.job_id = ANY (p_jobs) AND j.status = 'listed' AND o.verification_status = 'verified';
END $$;
--> statement-breakpoint
ALTER FUNCTION app_in_app_job_terms(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_in_app_job_terms(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_in_app_job_terms(uuid[]) TO autopilot_app, autopilot_worker;
