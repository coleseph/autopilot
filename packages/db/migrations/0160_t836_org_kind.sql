-- T-836 part 1 (docs/design/T-835.md 3.1): an organisation is made with a kind, `employer`,
-- `school` or `student_org`. The column and its CHECK came with T-837 part 1; nothing could set it.
-- This adds the three-argument form of the creating definer. The two-argument form stays until the
-- employer app calls the new one (expand, then contract). The kind is chosen once, here; only staff
-- change it later (a later part).
CREATE FUNCTION employer_create_org(p_name text, p_kind text, p_trace text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.user_id = '' SET app.system_scope = '' SET app.staff_id = '' SET app.state_transition = '' SET app.trace_id = ''
AS $$
DECLARE
  v_user uuid := app_current_employer_user();
  v_org uuid;
BEGIN
  IF v_user IS NULL OR NOT EXISTS (SELECT 1 FROM employer_users WHERE id = v_user AND status = 'active') THEN
    RAISE EXCEPTION 'an active employer user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('employer', 'school', 'student_org') THEN
    RAISE EXCEPTION 'unknown organisation kind' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO employer_orgs (name, kind, created_by) VALUES (btrim(p_name), p_kind, v_user) RETURNING id INTO v_org;
  INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES (v_org, v_user, 'owner');
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'org.create', 'org', v_org::text, p_trace);
  RETURN v_org;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_create_org(text, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_create_org(text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_create_org(text, text, text) TO autopilot_employer;
