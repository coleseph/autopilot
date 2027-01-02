-- T-969 part 3a (docs/design/T-969.md D2, D4): a job an employer wrote in the app is placed like any
-- other job and has its own T-959 switch, `('autopilot', 'in_app')`. Expand only.
--
-- - send_routes accepts the new pair and gets its row, at `nobody` like every other route. The pair is
--   tied together: an in-app job goes no other way, and no outside system goes `in_app`.
-- - Opening it to everyone stays refused: the pilot record has no way yet to hold an in-app run.
-- - app_close_send_route needs no change: since T-957 it moves the queued sends of every route.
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
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.mail_gate = ''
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
