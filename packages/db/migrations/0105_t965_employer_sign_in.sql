-- T-965 part 2b: signing an employer in. The API process has verified the person with the employer
-- WorkOS client (D3) before it calls employer_sign_in, which creates or refreshes that person's
-- employer_users row from the provider's subject and verified email, audits it, and returns the id.
-- Expand only: one function, a new gate setting and its two migrator policies.
--
-- The migrator may write employer_users only while app.employer_sign_in is 'on'. Only
-- employer_sign_in turns it on, and its own SET list puts it back when it returns, so the gate
-- never outlives the call. Every other definer function pins it to '' (the loop at the end).
GRANT INSERT ("provider_sub", "email", "display_name") ON "employer_users" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("email", "display_name") ON "employer_users" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_users_sign_in" ON "employer_users" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (current_setting('app.employer_sign_in', true) = 'on')
  WITH CHECK (current_setting('app.employer_sign_in', true) = 'on');
--> statement-breakpoint
CREATE FUNCTION employer_sign_in(p_sub text, p_email text, p_display_name text, p_trace text) RETURNS uuid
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
AS $$
DECLARE
  v_id uuid;
  v_status text;
BEGIN
  IF p_sub IS NULL OR length(p_sub) NOT BETWEEN 1 AND 255 OR p_email IS NULL THEN
    RAISE EXCEPTION 'a provider subject and a verified email are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM set_config('app.employer_sign_in', 'on', true);
  INSERT INTO employer_users (provider_sub, email, display_name)
    VALUES (p_sub, lower(p_email), p_display_name)
    ON CONFLICT (provider_sub) DO UPDATE
      SET email = EXCLUDED.email, display_name = coalesce(EXCLUDED.display_name, employer_users.display_name)
    RETURNING id, status INTO v_id, v_status;
  PERFORM set_config('app.employer_sign_in', '', true);
  -- The audit policy wants the row's user as the current employer user; this SET list restores it.
  PERFORM set_config('app.employer_user_id', v_id::text, true);
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (NULL, v_id, CASE WHEN v_status = 'active' THEN 'auth.sign_in' ELSE 'auth.sign_in_refused' END,
            NULL, NULL, p_trace);
  RETURN CASE WHEN v_status = 'active' THEN v_id END;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_sign_in(text, text, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_sign_in(text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_sign_in(text, text, text, text) TO autopilot_employer;
--> statement-breakpoint
-- Every other definer function, candidate or employer, pins the new gate to ''.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef AND p.proname <> 'employer_sign_in'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.employer_sign_in = ''''', r.fn);
  END LOOP;
END $$;
