-- T-968 part 3 (docs/design/T-968.md D9, D12 and section 7): what the employer API needs from the
-- database beyond part 2. Expand only: one column and four functions.
--
-- - employer_find_places and employer_places: the employer role holds no grant on geo_places, which
--   is candidate reference data (T-965 D2). It reads the public place names through these two, for
--   the job editor's place picker and for the register's place rules.
-- - employer_close_job: an owner or recruiter closes a published job. A job that staff hold keeps
--   its codes in closed_hold_codes, so closing and reopening never clears a hold.
-- - employer_reopen_job: always back to `checking` (or to the hold it had), never straight to
--   listed, so a reopened job passes the checks again (review condition 3 on #779).
-- The listed copy (`jobs`) is written by the listing worker of part 4 only; no job has one before.
ALTER TABLE "employer_jobs" ADD COLUMN "closed_hold_codes" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."closed_hold_codes" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT UPDATE ("closed_at", "closing_at", "closed_hold_codes") ON "employer_jobs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "name", "ascii_name", "region", "country", "population", "lat", "lon") ON "geo_places" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION employer_find_places(p_text text) RETURNS TABLE (id uuid, name text, region text, country text, population integer, lat double precision, lon double precision)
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
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_employer_user() IS NULL THEN
    RAISE EXCEPTION 'an employer user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(p_text) NOT BETWEEN 2 AND 80 THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT g.id, g.name, g.region, g.country, g.population, g.lat, g.lon FROM geo_places g
     WHERE starts_with(lower(g.ascii_name), lower(p_text)) OR starts_with(lower(g.name), lower(p_text))
     ORDER BY g.population DESC NULLS LAST, g.id LIMIT 20;
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_places(p_ids uuid[]) RETURNS TABLE (id uuid, name text, region text, country text, population integer, lat double precision, lon double precision)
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
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_employer_user() IS NULL THEN
    RAISE EXCEPTION 'an employer user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(p_ids) > 50 THEN
    RAISE EXCEPTION 'too many places' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
    SELECT g.id, g.name, g.region, g.country, g.population, g.lat, g.lon FROM geo_places g
     WHERE g.id = ANY (p_ids);
END $$;
--> statement-breakpoint
-- Returns `closed`, `already_closed`, `not_published` (a draft has nothing to close) or `not_found`.
CREATE FUNCTION employer_close_job(p_job uuid, p_trace text) RETURNS text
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
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_job employer_jobs%ROWTYPE;
BEGIN
  IF v_org IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job AND j.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_job.status = 'closed' THEN
    RETURN 'already_closed';
  END IF;
  IF v_job.status = 'draft' THEN
    RETURN 'not_published';
  END IF;
  UPDATE employer_jobs j
     SET status = 'closed', closed_at = now(), closed_hold_codes = j.hold_codes, hold_codes = '{}',
         checked_register_version = NULL, checked_at = NULL
   WHERE j.id = p_job;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'job.close', 'employer_job', p_job::text, p_trace);
  RETURN 'closed';
END $$;
--> statement-breakpoint
-- Returns `checking`, `held` (the job was held when it was closed), `not_closed`, `closing_date_past`,
-- `pay_range_required`, `reopen_cap` (20 a day for one person) or `not_found`.
CREATE FUNCTION employer_reopen_job(p_job uuid, p_closing_at timestamptz, p_trace text) RETURNS text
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
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_job employer_jobs%ROWTYPE;
  v_status text;
BEGIN
  IF v_org IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One reopen at a time per person, so the cap below cannot be raced past.
  PERFORM pg_advisory_xact_lock(hashtextextended('employer_reopen:' || v_user::text, 0));
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job AND j.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_job.status <> 'closed' THEN
    RETURN 'not_closed';
  END IF;
  IF p_closing_at IS NOT NULL AND p_closing_at <= now() THEN
    RETURN 'closing_date_past';
  END IF;
  IF v_job.pay_min IS NULL THEN
    RETURN 'pay_range_required';
  END IF;
  IF (SELECT count(*) FROM employer_audit_events a WHERE a.employer_user_id = v_user AND a.action = 'job.reopen'
        AND a.created_at > now() - interval '24 hours') >= 20 THEN
    RETURN 'reopen_cap';
  END IF;
  v_status := CASE WHEN cardinality(v_job.closed_hold_codes) > 0 THEN 'held' ELSE 'checking' END;
  UPDATE employer_jobs j
     SET status = v_status, closed_at = NULL, closing_at = p_closing_at, hold_codes = j.closed_hold_codes,
         closed_hold_codes = '{}', revision = j.revision + 1, checked_register_version = NULL, checked_at = NULL
   WHERE j.id = p_job;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'job.reopen', 'employer_job', p_job::text, p_trace);
  RETURN v_status;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_find_places(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_places(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_close_job(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_reopen_job(uuid, timestamptz, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_find_places(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_places(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_close_job(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_reopen_job(uuid, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_find_places(text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_places(uuid[]) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_close_job(uuid, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_reopen_job(uuid, timestamptz, text) TO autopilot_employer;
