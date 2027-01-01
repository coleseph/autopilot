-- T-968 part 4b (docs/design/T-968.md section 5): the console's queue of held jobs. Expand only: two
-- functions, one replaced, and two CHECKs that allow more. No role gains a grant on any table.
-- - staff_held_jobs(actor, limit): the held jobs, longest waiting first, with what the page shows: the
--   text and form the employer published, and what the checks matched. No member of the organisation and
--   no candidate. Active admin with a security key.
-- - staff_decide_held_job(actor, job, revision, decision, reason): `clear` sends the job through every
--   check once more with its codes let through for this very revision; `send_back` returns it to `draft`
--   and leaves the codes for the employer to read. Audited for staff and for the organisation.
-- Codes that say a question is refused (UNCLEARABLE_HOLDS) can only be sent back. The database repeats
-- that rule, so no console bug can list such a job.
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_ck";
--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_ck" CHECK ("action" in ('staff.sign_in', 'staff.sign_in_failed', 'staff.create', 'staff.disable', 'staff.enrol.issue', 'staff.key.enroll', 'staff.key.clone_suspected', 'staff.session.revoke_all', 'breakglass.request', 'breakglass.approve', 'breakglass.issue', 'terms.confirm', 'terms.withdraw', 'terms.grant', 'terms.close', 'invite.create', 'invite.cancel', 'employer_job.clear', 'employer_job.send_back'));
--> statement-breakpoint
-- A job staff sent back is a draft that still says why; publishing it again empties the codes.
ALTER TABLE "employer_jobs" DROP CONSTRAINT "employer_jobs_hold_ck";
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD CONSTRAINT "employer_jobs_hold_ck" CHECK (("status" = 'draft' OR ("status" = 'held') = (cardinality("hold_codes") > 0)) AND array_to_string("hold_codes", ',') ~ '^([a-z][a-z0-9_]{0,40}(,[a-z][a-z0-9_]{0,40})*)?$');
--> statement-breakpoint
-- Holding a job must not hide the same job on the company's own careers page. A role is open only while
-- its best copy is (T-961 D3), and the employer's copy is always the best one, so a held copy leaves the
-- role when another open posting is in it; the search reconcile then builds the role's row from that
-- posting (every 10 minutes). Listed again, the copy finds its role through dedupe. A closed job stays in
-- its role, which closes with it, as D3 says. Runs only inside the listing functions, as their owner.
CREATE OR REPLACE FUNCTION app_unlist_employer_job(p_public uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_role uuid := (SELECT j.role_id FROM jobs j WHERE j.id = p_public);
BEGIN
  UPDATE jobs SET closed_at = now() WHERE id = p_public AND closed_at IS NULL;
  IF v_role IS NULL OR EXISTS (SELECT 1 FROM jobs o WHERE o.role_id = v_role AND o.source_tier = 'employer_posted' AND o.closed_at IS NULL) THEN
    RETURN;
  END IF;
  DELETE FROM job_search s WHERE s.role_id = v_role;
  IF EXISTS (SELECT 1 FROM employer_jobs e WHERE e.job_id = p_public AND e.status = 'held')
     AND EXISTS (SELECT 1 FROM jobs o WHERE o.role_id = v_role AND o.closed_at IS NULL) THEN
    UPDATE jobs SET role_id = NULL WHERE id = p_public;
  END IF;
END $$;
--> statement-breakpoint
GRANT UPDATE ("role_id") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION staff_held_jobs(p_actor uuid, p_limit integer)
  RETURNS TABLE (id uuid, org_name text, domain text, verified boolean, title text, description text, remote_policy text,
                 remote_countries text[], pay_min numeric, pay_max numeric, pay_currency text, pay_period text,
                 revision integer, hold_codes text[], hold_findings jsonb, schema jsonb, places jsonb, updated_at timestamptz)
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
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM staff_users s WHERE s.id = p_actor AND s.disabled_at IS NULL AND s.role = 'admin'
       AND EXISTS (SELECT 1 FROM staff_security_keys k WHERE k.staff_user_id = s.id AND k.revoked_at IS NULL)) THEN
    RAISE EXCEPTION 'an admin with a security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.employer_listing', 'on', true);
  RETURN QUERY
    SELECT j.id, o.name, (SELECT c.domain FROM employer_domain_claims c WHERE c.org_id = j.org_id AND c.status = 'verified'
                           ORDER BY c.verified_at, c.id LIMIT 1),
           o.verification_status = 'verified', j.title, j.description, j.remote_policy, j.remote_countries,
           j.pay_min, j.pay_max, j.pay_currency, j.pay_period, j.revision, j.hold_codes, j.hold_findings, v.schema,
           coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'region', g.region, 'country', g.country,
                                                         'lat', g.lat, 'lon', g.lon) ORDER BY g.id)
                       FROM geo_places g WHERE g.id = ANY (j.place_ids)), '[]'::jsonb),
           j.updated_at
      FROM employer_jobs j JOIN employer_orgs o ON o.id = j.org_id
      LEFT JOIN employer_form_versions v ON v.id = j.live_form_version_id
     WHERE j.status = 'held'
     ORDER BY j.updated_at, j.id LIMIT least(greatest(p_limit, 1), 200);
END $$;
--> statement-breakpoint
-- Returns `cleared`, `sent_back`, `not_clearable`, or `stale` (the job changed, or is no longer held).
CREATE FUNCTION staff_decide_held_job(p_actor uuid, p_job uuid, p_revision integer, p_decision text, p_reason text) RETURNS text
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
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
AS $$
#variable_conflict use_column
DECLARE
  v_job employer_jobs%ROWTYPE;
  v_trace text := nullif(current_setting('app.trace_id', true), '');
  v_clear boolean := p_decision = 'clear';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM staff_users s WHERE s.id = p_actor AND s.disabled_at IS NULL AND s.role = 'admin'
       AND EXISTS (SELECT 1 FROM staff_security_keys k WHERE k.staff_user_id = s.id AND k.revoked_at IS NULL)) THEN
    RAISE EXCEPTION 'an admin with a security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_clear IS NULL OR p_reason IS NULL OR NOT (CASE p_decision
       WHEN 'clear' THEN p_reason IN ('question_is_fine', 'text_is_fine', 'not_a_scam', 'company_confirmed')
       WHEN 'send_back' THEN p_reason IN ('refused_question', 'text_needs_change', 'looks_like_a_scam', 'company_not_confirmed')
       ELSE false END) THEN
    RAISE EXCEPTION 'a decision and a reason from the lists are required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.employer_listing', 'on', true);
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job FOR UPDATE;
  IF NOT FOUND OR v_job.status <> 'held' OR v_job.revision IS DISTINCT FROM p_revision THEN
    RETURN 'stale';
  END IF;
  IF v_clear AND (cardinality(v_job.hold_codes) = 0 OR v_job.live_form_version_id IS NULL
      OR v_job.hold_codes && ARRAY['blocked_question', 'flag_without_reason', 'form_mismatch']) THEN
    RETURN 'not_clearable';
  END IF;
  IF v_clear THEN
    UPDATE employer_jobs SET status = 'checking', cleared_codes = v_job.hold_codes, cleared_revision = v_job.revision,
           hold_codes = '{}', hold_findings = '[]'::jsonb, check_tried_at = NULL
     WHERE id = p_job;
  ELSE
    UPDATE employer_jobs SET status = 'draft', cleared_codes = '{}', cleared_revision = NULL WHERE id = p_job;
  END IF;
  INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_job.org_id, CASE WHEN v_clear THEN 'job.staff_cleared' ELSE 'job.staff_sent_back' END, 'employer_job', p_job::text, v_trace);
  PERFORM app_staff_audit(p_actor, CASE WHEN v_clear THEN 'employer_job.clear' ELSE 'employer_job.send_back' END,
    'job=' || p_job::text || ' revision=' || p_revision::text || ' reason=' || p_reason || ' codes=' || array_to_string(v_job.hold_codes, ','));
  RETURN CASE WHEN v_clear THEN 'cleared' ELSE 'sent_back' END;
END $$;
--> statement-breakpoint
GRANT UPDATE ("cleared_codes", "cleared_revision") ON "employer_jobs" TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_held_jobs(uuid, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_held_jobs(uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_held_jobs(uuid, integer) TO autopilot_support;
--> statement-breakpoint
ALTER FUNCTION staff_decide_held_job(uuid, uuid, integer, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_decide_held_job(uuid, uuid, integer, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_decide_held_job(uuid, uuid, integer, text, text) TO autopilot_support;
