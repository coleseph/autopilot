-- T-959 part 3: read views of the send routes. Expand only; nothing here writes a route, a record
-- or an audience, and no route opens. Two SECURITY DEFINER functions, migrator-owned like every
-- T-959 definer. The send tables carry a migrator-only policy already (migration 0107), so these
-- two open no gate and pin them all.
--
-- 1. support_send_routes(): for the admin console. One row per hiring system and route: the
--    switch, each part of the pilot record as send_route_record_complete counts it, the last
--    health row, and whether the route is held (open, but with no health row and no change of its
--    own for 48 hours, which app_send_route_allows reads as closed). No user id, no attempt id and
--    no answer leaves it: counts, dates, enums and the deployed commit only. An active
--    administrator only.
-- 2. app_send_route_hold_hours(): for the operations gauges (scope ops_metrics). One number: how
--    long the longest-held open route has been held, in hours; 0 when none is.
CREATE FUNCTION support_send_routes()
  RETURNS TABLE (ats text, route text, audience text, passive_checks boolean, closed_reason text,
                 closed_at timestamptz, changed_at timestamptz, owner_set boolean,
                 deployed_commit text, census_sample integer, census_measured_on date,
                 census_ok boolean, runs integer, runs_ok integer, runs_passive integer,
                 review_ok boolean, record_complete boolean, health_at timestamptz,
                 health_decision text, held_since timestamptz)
  -- VOLATILE: it opens the app.support_check gate for its own role check.
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = ''
AS $$
#variable_conflict use_column
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_deployed text := (SELECT "commit_sha" FROM "deploy_state");
BEGIN
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support identity required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
   WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" = 'admin';
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT r."ats", r."route", r."audience", r."passive_checks", r."closed_reason", r."closed_at",
           r."changed_at", v_owner IS NOT NULL, v_deployed,
           c."sample", c."measured_on",
           coalesce(c."sample" >= 150 AND c."measured_on" >= current_date - 90, false),
           coalesce(l."runs", 0), coalesce(l."ok", 0), coalesce(l."passive", 0),
           coalesce(l."runs" >= 20 AND l."ok" >= 20 AND EXISTS (
             SELECT 1 FROM "send_pilot_reviews" v
              WHERE v."ats" = r."ats" AND v."route" = r."route" AND v."commit_sha" = v_deployed
                AND v."recorded_at" > l."last_at"
                AND v."recorded_at" > coalesce(r."closed_at", '-infinity')), false),
           send_route_record_complete(r."ats", r."route", false),
           h."recorded_at", h."decision",
           CASE WHEN r."audience" <> 'nobody'
                     AND greatest(r."changed_at", coalesce(h."recorded_at", r."changed_at"))
                         < now() - interval '48 hours'
                THEN greatest(r."changed_at", coalesce(h."recorded_at", r."changed_at"))
                     + interval '48 hours' END
      FROM "send_routes" r
      LEFT JOIN LATERAL (
        SELECT s."sample", s."measured_on" FROM "send_pilot_census" s
         WHERE s."ats" = r."ats" ORDER BY s."measured_on" DESC, s."recorded_at" DESC LIMIT 1) c ON true
      LEFT JOIN LATERAL (
        SELECT count(*)::integer AS "runs",
               (count(*) FILTER (WHERE x."verdict" = 'ok'))::integer AS "ok",
               (count(*) FILTER (WHERE x."verdict" = 'ok' AND x."check_class" = 'passive'))::integer AS "passive",
               max(x."recorded_at") AS "last_at"
          FROM (SELECT p."verdict", p."check_class", p."recorded_at" FROM "send_pilot_runs" p
                 WHERE p."ats" = r."ats" AND p."route" = r."route" AND p."pilot_user_id" = v_owner
                   AND p."recorded_at" > coalesce(r."closed_at", '-infinity')
                 ORDER BY p."recorded_at" DESC, p."id" DESC LIMIT 20) x) l ON true
      LEFT JOIN LATERAL (
        SELECT g."recorded_at", g."decision" FROM "send_route_health" g
         WHERE g."ats" = r."ats" AND g."route" = r."route"
         ORDER BY g."recorded_at" DESC LIMIT 1) h ON true
     ORDER BY r."ats", r."route";
END $$;
--> statement-breakpoint
ALTER FUNCTION support_send_routes() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_send_routes() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_send_routes() TO autopilot_support;
--> statement-breakpoint
CREATE FUNCTION app_send_route_hold_hours() RETURNS double precision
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
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL
     OR app_current_system_scope() IS DISTINCT FROM 'ops_metrics' THEN
    RAISE EXCEPTION 'send route holds require system scope ops_metrics' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN coalesce((
    SELECT max(extract(epoch FROM now() - (greatest(r."changed_at", coalesce(h."at", r."changed_at")) + interval '48 hours')) / 3600.0)
      FROM "send_routes" r
      LEFT JOIN LATERAL (SELECT max(g."recorded_at") AS "at" FROM "send_route_health" g
                          WHERE g."ats" = r."ats" AND g."route" = r."route") h ON true
     WHERE r."audience" <> 'nobody'
       AND greatest(r."changed_at", coalesce(h."at", r."changed_at")) < now() - interval '48 hours'), 0);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_send_route_hold_hours() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_send_route_hold_hours() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_send_route_hold_hours() TO autopilot_worker;
