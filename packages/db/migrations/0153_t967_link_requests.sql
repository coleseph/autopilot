-- T-967 part 2a: the pasted link (docs/design/T-967.md D2, D3, D4, D12). Expand only.
--   * employer_link_request_create stores a link and answers at once; no fetch happens in the API process.
--     The limits are taken inside the request transaction under a lock on the organisation (as #766):
--     5 open requests and 20 requests in 24 hours.
--   * The worker (scope employer_link) claims requests, asks app_link_authorize whether the board or page
--     belongs to the organisation BEFORE any company_boards row is written (W2 on #963), and records the result.
--   * A board is authorised when its page host sits under a domain the organisation verified, or the board is already
--     stored, confirmed, and belongs to a company under such a domain. Nothing else lists a board for an employer.
GRANT SELECT ("ats", "slug", "url", "company_id") ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
DROP POLICY "employer_audit_events_claim_sweep" ON "employer_audit_events";--> statement-breakpoint
CREATE POLICY "employer_audit_events_claim_sweep" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (employer_user_id IS NULL AND action LIKE 'system.%' AND org_id IS NOT NULL
    AND nullif(current_setting('app.system_scope', true), '') IN ('employer_claim_sweep', 'employer_link'));--> statement-breakpoint
CREATE FUNCTION employer_link_request_create(p_url text, p_trace text) RETURNS TABLE (outcome text, id uuid)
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
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_id uuid;
BEGIN
  PERFORM set_config('app.employer_claims', 'on', true);
  IF v_org IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The lock on the organisation row makes both limits impossible to race past.
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org FOR UPDATE) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_url IS NULL OR length(p_url) > 2048 OR p_url !~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?$' THEN
    RETURN QUERY SELECT 'invalid_url'::text, NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM employer_link_requests r WHERE r.org_id = v_org AND r.status IN ('pending', 'reading', 'listing')) >= 5 THEN
    RETURN QUERY SELECT 'too_many_open'::text, NULL::uuid;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM employer_link_requests r WHERE r.org_id = v_org AND r.created_at > now() - interval '24 hours') >= 20 THEN
    RETURN QUERY SELECT 'daily_cap'::text, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO employer_link_requests (org_id, created_by, url) VALUES (v_org, v_user, p_url) RETURNING employer_link_requests.id INTO v_id;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'employer_link.request', 'employer_link_request', v_id::text, p_trace);
  RETURN QUERY SELECT 'queued'::text, v_id;
END $$;
--> statement-breakpoint
-- The worker takes requests in order. A request 'reading' for more than 10 minutes was dropped by a dead worker.
CREATE FUNCTION app_link_claim(p_limit integer) RETURNS TABLE (id uuid, org_id uuid, url text)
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
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.employer_claims = ''
  SET app.user_id = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'employer_link' THEN
    RAISE EXCEPTION 'employer_link scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.employer_claims', 'on', true);
  RETURN QUERY
    WITH taken AS (
      SELECT r.id FROM employer_link_requests r
       WHERE r.status = 'pending' OR (r.status = 'reading' AND r.updated_at < now() - interval '10 minutes')
       ORDER BY r.created_at, r.id LIMIT least(greatest(coalesce(p_limit, 5), 1), 20) FOR UPDATE SKIP LOCKED)
    UPDATE employer_link_requests q SET status = 'reading' FROM taken WHERE q.id = taken.id
    RETURNING q.id, q.org_id, q.url;
END $$;
--> statement-breakpoint
-- D3: does this board belong to the organisation? Only a page's own JobPosting markup on a verified domain, or a stored
-- confirmed board of such a company. A link from the organisation's page to an ATS board proves nothing (D1).
CREATE FUNCTION app_link_authorize(p_org uuid, p_ats text, p_slug text, p_host text) RETURNS boolean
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
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.employer_claims = ''
  SET app.user_id = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'employer_link' THEN
    RAISE EXCEPTION 'employer_link scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.employer_claims', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM employer_domain_claims d
     WHERE d.org_id = p_org AND d.status = 'verified' AND p_ats = 'jsonld' AND lower(p_slug) = lower(p_host)
       AND (lower(p_host) = d.domain OR right(lower(p_host), length(d.domain) + 1) = '.' || d.domain))
  OR EXISTS (
    SELECT 1 FROM company_boards b
      JOIN companies c ON c.id = b.company_id
      JOIN employer_domain_claims d ON d.org_id = p_org AND d.status = 'verified'
       AND (lower(c.domain) = d.domain OR right(lower(c.domain), length(d.domain) + 1) = '.' || d.domain)
     WHERE b.ats = p_ats AND b.slug = p_slug
       AND b.confirmed_via IS NOT NULL AND b.confirm_blocked_at IS NULL AND b.retired_at IS NULL)
  INTO v_ok;
  RETURN v_ok;
END $$;
--> statement-breakpoint
-- The outcome. A listed board (stored, authorised) is due at once so its first listing is under a minute away (D4).
CREATE FUNCTION app_link_decide(p_request uuid, p_status text, p_code text, p_ats text, p_slug text, p_jobs integer) RETURNS boolean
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
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.employer_claims = ''
  SET app.user_id = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid;
  v_board uuid;
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'employer_link' THEN
    RAISE EXCEPTION 'employer_link scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.employer_claims', 'on', true);
  IF p_status NOT IN ('listing', 'listed', 'refused', 'failed') OR (p_code IS NOT NULL AND p_code !~ '^[a-z_]{1,40}$') THEN
    RAISE EXCEPTION 'invalid decision' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT r.org_id INTO v_org FROM employer_link_requests r WHERE r.id = p_request AND r.status IN ('reading', 'listing') FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_status IN ('listing', 'listed') THEN
    SELECT b.id INTO v_board FROM company_boards b WHERE b.ats = p_ats AND b.slug = p_slug AND b.retired_at IS NULL;
    IF v_board IS NULL THEN RETURN false; END IF;
    UPDATE company_boards SET due_at = least(coalesce(due_at, now()), now()) WHERE id = v_board;
  END IF;
  UPDATE employer_link_requests SET status = p_status, code = p_code, board_id = v_board, job_count = p_jobs,
         terminal_at = CASE WHEN p_status = 'listing' THEN NULL ELSE now() END
   WHERE id = p_request;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, NULL, 'system.link_decided', 'employer_link_request', p_request::text || ':' || p_status || coalesce(':' || p_code, ''),
            'link-' || substr(p_request::text, 1, 8));
  RETURN true;
END $$;
--> statement-breakpoint
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'employer_link_request_create(text, text)', 'app_link_claim(integer)', 'app_link_authorize(uuid, text, text, text)',
    'app_link_decide(uuid, text, text, text, text, integer)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO autopilot_migrator', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_link_request_create(text, text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_link_claim(integer) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_link_authorize(uuid, text, text, text) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_link_decide(uuid, text, text, text, text, integer) TO autopilot_worker;
