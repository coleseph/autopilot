-- T-969 part 3e (docs/design/T-969.md section 9): the T-959 pilot record can hold in-app sends, so the
-- in-app route can open to everyone after 20 good ones. Expand only.
--
-- - send_pilot_runs and send_pilot_reviews accept the pair ('autopilot', 'in_app'). For such a run
--   attempt_id is the application, because no browser attempt exists.
-- - app_record_in_app_pilot_run records one. `ok` is computed here, as for a browser run: the pilot
--   owner's application was sent by the worker, to a test organisation, after the last close; the copy
--   the employer holds is the one on the candidate's receipt; and a member of the organisation opened
--   it within 72 hours. Those are what confirmed_on_page and confirmed_by_email mean on an in-app run.
-- - send_route_record_complete asks for no census on this route (it counts bot checks on other
--   companies' forms) and never opens passive checks on it.
--> statement-breakpoint
ALTER TABLE "send_pilot_runs" DROP CONSTRAINT "send_pilot_runs_ats_ck";
--> statement-breakpoint
ALTER TABLE "send_pilot_runs" DROP CONSTRAINT "send_pilot_runs_route_ck";
--> statement-breakpoint
ALTER TABLE "send_pilot_runs" ADD CONSTRAINT "send_pilot_runs_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby', 'autopilot'));
--> statement-breakpoint
ALTER TABLE "send_pilot_runs" ADD CONSTRAINT "send_pilot_runs_route_ck" CHECK ("route" in ('extension', 'runner', 'in_app') AND ("ats" = 'autopilot') = ("route" = 'in_app'));
--> statement-breakpoint
ALTER TABLE "send_pilot_reviews" DROP CONSTRAINT "send_pilot_reviews_ats_ck";
--> statement-breakpoint
ALTER TABLE "send_pilot_reviews" DROP CONSTRAINT "send_pilot_reviews_route_ck";
--> statement-breakpoint
ALTER TABLE "send_pilot_reviews" ADD CONSTRAINT "send_pilot_reviews_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby', 'autopilot'));
--> statement-breakpoint
ALTER TABLE "send_pilot_reviews" ADD CONSTRAINT "send_pilot_reviews_route_ck" CHECK ("route" in ('extension', 'runner', 'in_app') AND ("ats" = 'autopilot') = ("route" = 'in_app'));
--> statement-breakpoint
-- The recorder reads the pilot owner's own application and receipt, and nobody else's.
CREATE POLICY "applications_send_pilot_gate" ON "applications" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.send_pilot', true), '') = 'on' AND "user_id" = (SELECT "pilot_user_id" FROM "send_pilot_owner"));
--> statement-breakpoint
CREATE POLICY "application_receipts_send_pilot_gate" ON "application_receipts" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.send_pilot', true), '') = 'on' AND "user_id" = (SELECT "pilot_user_id" FROM "send_pilot_owner"));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION send_route_record_complete(p_ats text, p_route text, p_passive boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.employer_stage = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.mail_gate = ''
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
  -- An in-app form carries no bot check, so there is none to open.
  IF p_passive AND p_route = 'in_app' THEN
    RETURN false;
  END IF;
  -- 1. A census of this system, at most 90 days old, with at least 150 forms. Not for in-app sends: the
  --    form is our own, and its checks are the listing checks.
  IF p_route <> 'in_app' AND NOT EXISTS (SELECT 1 FROM "send_pilot_census"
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
-- Without a verdict the run is `ok` or is refused and nothing is written; a watcher may record only
-- `wrong_submit` or `unclear` (an in-app form has no check to mishandle).
CREATE FUNCTION app_record_in_app_pilot_run(p_application uuid, p_verdict text, p_staff uuid, p_trace text) RETURNS text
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
  SET app.employer_stage = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.mail_gate = ''
AS $$
DECLARE
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_since timestamptz;
  v_run record;
  v_intact boolean;
  v_opened boolean;
  v_verdict text := coalesce(p_verdict, 'ok');
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  IF p_verdict IS NOT NULL AND p_verdict NOT IN ('wrong_submit', 'unclear') THEN
    RAISE EXCEPTION 'a watcher records only wrong_submit or unclear' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'no pilot owner is set' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.send_pilot', 'on', true);
  PERFORM set_config('app.in_app_delivery', 'on', true);
  SELECT o."is_test", r."copy_id", r."actor", r."sent_at", r."payload_digest" AS sent_digest,
         s."payload_digest" AS held_digest
    INTO v_run
    FROM "applications" a
    JOIN "employer_jobs" j ON j."job_id" = a."job_id"
    JOIN "employer_orgs" o ON o."id" = j."org_id"
    LEFT JOIN "application_receipts" r ON r."application_id" = a."id" AND r."user_id" = v_owner
    LEFT JOIN "shared_applications" s ON s."id" = r."copy_id" AND s."org_id" = j."org_id"
   WHERE a."id" = p_application AND a."user_id" = v_owner;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not an in-app application of the pilot owner' USING ERRCODE = 'check_violation';
  END IF;
  v_intact := v_run.held_digest IS NOT NULL AND v_run.held_digest = v_run.sent_digest;
  v_opened := v_intact AND EXISTS (
    SELECT 1 FROM "employer_audit_events" e
     WHERE e."action" = 'application.read' AND e."subject_id" = v_run."copy_id"::text
       AND e."created_at" BETWEEN v_run."sent_at" AND v_run."sent_at" + interval '72 hours');
  PERFORM set_config('app.in_app_delivery', '', true);
  PERFORM set_config('app.send_pilot', '', true);
  IF v_verdict = 'ok' THEN
    IF NOT v_run."is_test" THEN
      RAISE EXCEPTION 'a pilot send goes to a test organisation' USING ERRCODE = 'check_violation';
    END IF;
    IF v_run."actor" IS DISTINCT FROM 'worker' THEN
      RAISE EXCEPTION 'the application was not sent automatically' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT (v_intact AND v_opened) THEN
      RAISE EXCEPTION 'not confirmed by the stored copy and an opening by the employer' USING ERRCODE = 'check_violation';
    END IF;
    -- As for a browser run: a send on the code that caused a close, or before this owner, never counts.
    v_since := greatest(
      (SELECT "closed_at" FROM "send_routes" WHERE "ats" = 'autopilot' AND "route" = 'in_app'),
      (SELECT "set_at" FROM "send_pilot_owner"));
    IF v_run."sent_at" <= v_since THEN
      RAISE EXCEPTION 'the application was sent before the last close or before this owner was set' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  INSERT INTO "send_pilot_runs" ("ats", "route", "attempt_id", "pilot_user_id", "verdict", "check_class",
                                 "confirmed_on_page", "confirmed_by_email", "recorded_by", "trace_id")
    VALUES ('autopilot', 'in_app', p_application, v_owner, v_verdict, 'none', v_intact, v_opened,
            'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.run_recorded', 'application', p_application::text, v_verdict, p_trace);
  RETURN v_verdict;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_record_in_app_pilot_run(uuid, text, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_in_app_pilot_run(uuid, text, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_in_app_pilot_run(uuid, text, uuid, text) TO autopilot_ops;
