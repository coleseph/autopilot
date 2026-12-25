-- T-933: two operator switches hide the app's purchase links (Upgrade, Manage payment) per platform
-- without a release. `billing.links.off.ios` and `billing.links.off.android` on, or unreadable, = the
-- links are hidden and the API refuses an app checkout (403 purchase_links_off). Same writer as every
-- other switch: the only change to app_set_global_flag is the two extra allowlisted keys (the body is
-- otherwise 0097's).
CREATE OR REPLACE FUNCTION app_set_global_flag(p_key text, p_value jsonb, p_staff uuid, p_trace text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = ''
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
               'billing.links.off.android') THEN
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
END $$;
--> statement-breakpoint
-- CREATE OR REPLACE keeps the owner and grants, but this body pins only the gates that existed in
-- 0047, so every definer function gets every gate pinned again.
DO $$
DECLARE r record; g text;
BEGIN
  FOREACH g IN ARRAY ARRAY['app.job_closure','app.llm_budget','app.notify_lookup','app.files_sweep',
    'app.outbox_admin','app.enrich_demand','app.match_fanout','app.ops_metrics','app.audit_export',
    'app.email_fingerprint','app.account_flags','app.posting_clear','app.push_token_claim']
  LOOP
    FOR r IN
      SELECT p.oid::regprocedure::text AS fn
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef
         AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    LOOP
      EXECUTE format('ALTER FUNCTION %s SET %s = ''''', r.fn, g);
    END LOOP;
  END LOOP;
END $$;
