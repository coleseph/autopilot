-- T-965 follow-up (review nit on #766): employer_sign_in leaves a disabled account untouched.
-- Before, the upsert refreshed a disabled row's email and name from the provider and only then
-- refused it. Now the row is locked and read first, and only an active or new row is written.
-- CREATE OR REPLACE keeps the owner and the grants; the SET list is the full current one,
-- including app.send_pilot (pinned on every definer by 0107).
CREATE OR REPLACE FUNCTION employer_sign_in(p_sub text, p_email text, p_display_name text, p_trace text) RETURNS uuid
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
  SET app.send_pilot = ''
AS $$
DECLARE
  v_id uuid;
  v_status text;
BEGIN
  IF p_sub IS NULL OR length(p_sub) NOT BETWEEN 1 AND 255 OR p_email IS NULL THEN
    RAISE EXCEPTION 'a provider subject and a verified email are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM set_config('app.employer_sign_in', 'on', true);
  -- The row is locked first, so a disabled account is refused without being touched: its email
  -- and name are never refreshed from the provider.
  SELECT id, status INTO v_id, v_status FROM employer_users WHERE provider_sub = p_sub FOR UPDATE;
  IF v_id IS NULL OR v_status = 'active' THEN
    INSERT INTO employer_users (provider_sub, email, display_name)
      VALUES (p_sub, lower(p_email), p_display_name)
      ON CONFLICT (provider_sub) DO UPDATE
        SET email = EXCLUDED.email, display_name = coalesce(EXCLUDED.display_name, employer_users.display_name)
        WHERE employer_users.status = 'active'
      RETURNING id, status INTO v_id, v_status;
    IF v_id IS NULL THEN
      -- A concurrent first sign-in disabled before this one: read it without changing it.
      SELECT id, status INTO v_id, v_status FROM employer_users WHERE provider_sub = p_sub;
    END IF;
  END IF;
  PERFORM set_config('app.employer_sign_in', '', true);
  -- The audit policy wants the row's user as the current employer user; this SET list restores it.
  PERFORM set_config('app.employer_user_id', v_id::text, true);
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (NULL, v_id, CASE WHEN v_status = 'active' THEN 'auth.sign_in' ELSE 'auth.sign_in_refused' END,
            NULL, NULL, p_trace);
  RETURN CASE WHEN v_status = 'active' THEN v_id END;
END $$;
