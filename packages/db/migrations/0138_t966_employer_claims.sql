-- T-966 part 3b (docs/design/T-966.md section 6, D9, D11): the owner's three writes on a domain
-- claim. The employer role can read its organisation's claims (0118) and write none. These definers
-- are the only writers, so the token is stored as a hash only, the limits cannot be raced past, and
-- every step is audited with the employer user. Expand-only: new functions, no table change.
--
-- - employer_claim_create: owner only; at most 3 open claims per organisation and 10 claims per
--   employer user per day; one live claim per organisation and domain (the unique index). The
--   organisation moves from unverified to pending. The token expires after 14 days.
-- - employer_claim_check: owner only; asks the verifier for a re-check by clearing last_checked_at,
--   at most once a minute per claim.
-- - employer_claim_withdraw: owner only; removes an unverified claim.
--> statement-breakpoint
CREATE FUNCTION employer_claim_create(p_domain text, p_method text, p_token_hash bytea, p_trace text) RETURNS TABLE (kind text, id uuid, expires_at timestamptz)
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
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_id uuid;
  v_exp timestamptz := now() + interval '14 days';
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One claim at a time per organisation, so the open-claim cap cannot be raced past.
  PERFORM pg_advisory_xact_lock(hashtextextended('employer_claim:' || v_org::text, 0));
  IF (SELECT count(*) FROM employer_domain_claims c WHERE c.org_id = v_org AND c.status IN ('pending', 'review', 'disputed')) >= 3 THEN
    RETURN QUERY SELECT 'too_many_open'::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM employer_audit_events a WHERE a.employer_user_id = v_user AND a.action = 'verification.claim_created' AND a.created_at >= now() - interval '1 day') >= 10 THEN
    RETURN QUERY SELECT 'daily_cap'::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  -- A domain with an open dispute takes no new claim (build condition 7 on #744); the answer is the same as for a live claim, so it says nothing about who holds it.
  IF EXISTS (SELECT 1 FROM employer_verification_disputes d WHERE d.domain = p_domain AND d.status = 'open') OR EXISTS (SELECT 1 FROM employer_domain_claims c WHERE c.org_id = v_org AND c.domain = p_domain AND c.status IN ('pending', 'review', 'verified', 'disputed')) THEN
    RETURN QUERY SELECT 'exists'::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, expires_at)
    VALUES (v_org, p_domain, p_method, p_token_hash, v_exp) RETURNING employer_domain_claims.id INTO v_id;
  UPDATE employer_orgs SET verification_status = 'pending' WHERE id = v_org AND verification_status = 'unverified';
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'verification.claim_created', 'domain_claim', v_id::text, p_trace);
  RETURN QUERY SELECT 'created'::text, v_id, v_exp;
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_claim_check(p_claim uuid, p_trace text) RETURNS text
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
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_row employer_domain_claims%ROWTYPE;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_row FROM employer_domain_claims c WHERE c.id = p_claim AND c.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_row.status NOT IN ('pending', 'review', 'lapsed') THEN RETURN 'not_checkable'; END IF;
  IF v_row.last_checked_at IS NOT NULL AND v_row.last_checked_at > now() - interval '1 minute' THEN RETURN 'too_soon'; END IF;
  -- The write below clears last_checked_at, so the limit also reads the newest request in the audit trail.
  IF EXISTS (SELECT 1 FROM employer_audit_events e WHERE e.action = 'verification.check_requested' AND e.subject_id = p_claim::text AND e.employer_user_id = v_user AND e.created_at > now() - interval '1 minute') THEN RETURN 'too_soon'; END IF;
  UPDATE employer_domain_claims SET last_checked_at = NULL WHERE id = p_claim;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'verification.check_requested', 'domain_claim', p_claim::text, p_trace);
  RETURN 'queued';
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_claim_withdraw(p_claim uuid, p_trace text) RETURNS text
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
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_status text;
BEGIN
  IF v_org IS NULL OR v_user IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.status INTO v_status FROM employer_domain_claims c WHERE c.id = p_claim AND c.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  -- A verified claim is what holds the organisation's verification: staff end it, not a click.
  IF v_status = 'verified' THEN RETURN 'verified'; END IF;
  DELETE FROM employer_domain_claims WHERE id = p_claim;
  UPDATE employer_orgs o SET verification_status = 'unverified'
   WHERE o.id = v_org AND o.verification_status = 'pending'
     AND NOT EXISTS (SELECT 1 FROM employer_domain_claims c WHERE c.org_id = v_org AND c.status IN ('pending', 'review', 'disputed'));
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'verification.claim_withdrawn', 'domain_claim', p_claim::text, p_trace);
  RETURN 'withdrawn';
END $$;
--> statement-breakpoint
-- What the three functions need, and no more: the claim rows, the organisation's status, and a count
-- of the audit rows that make the daily cap.
GRANT SELECT, INSERT, DELETE ON "employer_domain_claims" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("last_checked_at") ON "employer_domain_claims" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_domain_claims_definer" ON "employer_domain_claims" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
GRANT UPDATE ("verification_status") ON "employer_orgs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("domain", "status") ON "employer_verification_disputes" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_verification_disputes_definer" ON "employer_verification_disputes" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  -- An open dispute on a domain refuses every organisation's new claim, so the row cannot be scoped to one
  -- organisation; it is visible only to a function that runs for an employer (a candidate definer has the
  -- employer settings pinned empty), and only the domain and status columns are granted.
  USING (status = 'open' AND app_current_employer_org() IS NOT NULL);
--> statement-breakpoint
GRANT SELECT ON "employer_audit_events" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_audit_events_definer_read" ON "employer_audit_events" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (employer_user_id = app_current_employer_user());
--> statement-breakpoint
ALTER FUNCTION employer_claim_create(text, text, bytea, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_claim_check(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_claim_withdraw(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_claim_create(text, text, bytea, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_claim_check(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_claim_withdraw(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_claim_create(text, text, bytea, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_claim_check(uuid, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_claim_withdraw(uuid, text) TO autopilot_employer;
