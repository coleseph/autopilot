-- T-967 part 3b: the organisation's own companies, so an owner can pick which one to give permission for.
-- A company is listed only when its domain is under one of the organisation's verified domains, the
-- same test as employer_grant_permission. Names and ids only; read-only.
CREATE FUNCTION employer_org_companies() RETURNS TABLE (company_id uuid, name text)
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
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.employer_claims = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_role text := app_current_employer_role();
BEGIN
  IF v_org IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT DISTINCT c.id, c.name FROM companies c
      JOIN employer_domain_claims d ON d.org_id = v_org AND d.status = 'verified'
       AND (lower(c.domain) = d.domain OR right(lower(c.domain), length(d.domain) + 1) = '.' || d.domain)
     ORDER BY c.name, c.id LIMIT 50;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_org_companies() OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_org_companies() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_org_companies() TO autopilot_employer;
