-- T-914: the minimum phone-app version, per platform, written only by an operator.
-- app_set_global_flag (0047) is the only writer of feature_flags. This adds two allowlisted keys,
-- mobile.min_version.ios and mobile.min_version.android, with the same value shape as
-- extension.min_version: a dotted version, or null for no minimum. Nothing else changes: owner,
-- search_path and the EXECUTE grant to autopilot_ops carry over from CREATE OR REPLACE.
-- CREATE OR REPLACE resets the function's SET list to the one given, so every gate in DEFINER_GATES
-- (definer-gates.int.test.ts) is pinned here again, including those later migrations added.
-- Expand-only: a build from before this migration never writes these keys.
CREATE OR REPLACE FUNCTION app_set_global_flag(p_key text, p_value jsonb, p_staff uuid, p_trace text)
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
               'notify.native_push.kill') THEN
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
END $$;;
