-- T-510 CO-8: incident switches and revocation floors are written only by an operator.
-- Before this migration feature_flags (global, no RLS) was writable by autopilot_worker, the role
-- that parses untrusted email, crawled pages and ATS forms (ADR-0026): code running there could
-- turn auto.kill or agents.kill.* off, or move a revocation floor back, with no audit row.
--
-- Now:
--   * autopilot_worker keeps SELECT only on feature_flags.
--   * The only writer is app_set_global_flag(), a migrator-owned SECURITY DEFINER function. It
--     takes an allowlisted key and a value of that key's shape, requires system scope
--     ops_switch, and writes the ops audit row itself in the same statement.
--   * EXECUTE goes to the new group role autopilot_ops alone. Its only member is the login
--     autopilot_ops_login, which the ops CLI uses (infra grants it rds_iam, no password).
--     Neither the API nor worker logins are members.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_ops') THEN
    CREATE ROLE autopilot_ops NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_ops_login') THEN
    CREATE ROLE autopilot_ops_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_ops;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_ops_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_ops_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_ops;
--> statement-breakpoint
GRANT SELECT ON "feature_flags" TO autopilot_ops;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "feature_flags" FROM autopilot_worker;
--> statement-breakpoint
-- The definer's own rights: write flag rows, and insert the ops audit rows (user-less, staff actor).
GRANT SELECT, INSERT, UPDATE ON "feature_flags" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "audit_events_ops_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('ops.switch', 'agent.kill_switch'));
--> statement-breakpoint
CREATE FUNCTION app_set_global_flag(p_key text, p_value jsonb, p_staff uuid, p_trace text)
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
               'agents.kill.content', 'agents.kill.portfolio', 'auto.kill') THEN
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
ALTER FUNCTION app_set_global_flag(text, jsonb, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_set_global_flag(text, jsonb, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_set_global_flag(text, jsonb, uuid, text) TO autopilot_ops;
