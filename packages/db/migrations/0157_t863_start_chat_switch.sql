-- T-863: the switch `start_chat` opens the start page's API to visitors without an account. Same writer and
-- same audit row as every other switch: the only change to app_set_global_flag is one more boolean key. While
-- it is off, missing or unreadable the routes are a 404. Its row and its opposite sense (on opens, off closes)
-- are in docs/runbooks/incident-response.md. CREATE OR REPLACE keeps the owner and the grants.
CREATE OR REPLACE FUNCTION public.app_set_global_flag(p_key text, p_value jsonb, p_staff uuid, p_trace text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET "app.auth_lookup" TO ''
 SET "app.billing_lookup" TO ''
 SET "app.gmail_lookup" TO ''
 SET "app.support_user" TO ''
 SET "app.support_scope" TO ''
 SET "app.support_check" TO ''
 SET "app.audio_sweep" TO ''
 SET "app.job_closure" TO ''
 SET "app.llm_budget" TO ''
 SET "app.enrich_demand" TO ''
 SET "app.notify_lookup" TO ''
 SET "app.files_sweep" TO ''
 SET "app.outbox_admin" TO ''
 SET "app.match_fanout" TO ''
 SET "app.ops_metrics" TO ''
 SET "app.email_fingerprint" TO ''
 SET "app.audit_export" TO ''
 SET "app.account_flags" TO ''
 SET "app.posting_clear" TO ''
 SET "app.push_token_claim" TO ''
 SET "app.employer_user_id" TO ''
 SET "app.employer_org_id" TO ''
 SET "app.employer_sign_in" TO ''
 SET "app.send_pilot" TO ''
 SET "app.send_health" TO ''
 SET "app.crawl_demand" TO ''
 SET "app.detail_request" TO ''
 SET "app.invite_redeem" TO ''
 SET "app.job_archive" TO ''
AS $$
DECLARE
  v_shown text;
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
  IF p_key IN ('agents.kill.all', 'agents.kill.follow_up', 'agents.kill.outreach',
               'agents.kill.content', 'agents.kill.portfolio', 'auto.kill',
               'notify.native_push.kill', 'billing.links.off.ios',
               'billing.links.off.android', 'start_chat') THEN
    IF p_value IS NULL OR jsonb_typeof(p_value) <> 'boolean' THEN
      RAISE EXCEPTION 'a switch takes true or false' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_shown := CASE WHEN p_value = 'true'::jsonb THEN 'on' ELSE 'off' END;
  ELSIF p_key IN ('sessions.not_before', 'pairings.not_before') THEN
    IF p_value IS NULL OR NOT (jsonb_typeof(p_value) = 'null' OR (jsonb_typeof(p_value) = 'string'
        AND p_value #>> '{}' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$')) THEN
      RAISE EXCEPTION 'a floor takes an ISO UTC time or null' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_shown := coalesce(p_value #>> '{}', 'none');
  ELSIF p_key = 'extension.min_version' THEN
    IF p_value IS NULL OR NOT (jsonb_typeof(p_value) = 'null' OR (jsonb_typeof(p_value) = 'string'
        AND p_value #>> '{}' ~ '^\d{1,5}(\.\d{1,5}){0,3}$')) THEN
      RAISE EXCEPTION 'a minimum version takes a dotted version or null' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_shown := coalesce(p_value #>> '{}', 'none');
  ELSIF p_key IN ('mobile.min_version.ios', 'mobile.min_version.android') THEN
    IF p_value IS NULL OR NOT (jsonb_typeof(p_value) = 'null' OR (jsonb_typeof(p_value) = 'string'
        AND p_value #>> '{}' ~ '^\d{1,5}(\.\d{1,5}){0,3}$')) THEN
      RAISE EXCEPTION 'a minimum version takes a dotted version or null' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_shown := coalesce(p_value #>> '{}', 'none');
  ELSE
    RAISE EXCEPTION 'unknown global flag' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "feature_flags" ("key", "description", "default_value")
    VALUES (p_key, 'Global incident switch (T-510 CO-8)', p_value)
    ON CONFLICT ("key") DO UPDATE SET "default_value" = EXCLUDED."default_value";
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text,
            CASE WHEN p_key LIKE 'agents.kill.%' THEN 'agent.kill_switch' ELSE 'ops.switch' END,
            'system_scope', p_key || '=' || v_shown, 'incident', p_trace);
END $$
