-- T-969 part 3c (docs/design/T-969.md section 7 and review conditions 4 and 9): what happens to a copy
-- after the candidate withdrew it, and to files that no copy names. Expand only.
--
-- - app_shred_shared_copies drops the content and the key of a withdrawn copy once its hold is over. The
--   organisation keeps the name, the job and the dates.
-- - app_unreferenced_shared_files answers, for object keys found in storage, which ones no copy names. The
--   worker asks for old objects only, so an attempt that is still running is never touched.
GRANT UPDATE ("enc_payload", "payload_digest", "wrapped_key", "file_keys") ON "shared_applications" TO autopilot_migrator;
--> statement-breakpoint
DROP POLICY "employer_audit_events_withdrawn" ON "employer_audit_events";
--> statement-breakpoint
-- No employer user is on either row: a withdrawal is the candidate's act, and a shredding is ours.
CREATE POLICY "employer_audit_events_withdrawn" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND employer_user_id IS NULL AND action IN ('application.withdrawn', 'application.shredded'));
--> statement-breakpoint
ALTER TABLE "employer_audit_events" DROP CONSTRAINT "employer_audit_events_actor_ck";
--> statement-breakpoint
ALTER TABLE "employer_audit_events" ADD CONSTRAINT "employer_audit_events_actor_ck" CHECK ("employer_user_id" IS NOT NULL OR "action" LIKE 'verification.%' OR "action" LIKE 'system.%' OR "action" IN ('job.listed', 'job.rechecked', 'job.held', 'job.closed_due', 'job.staff_cleared', 'job.staff_sent_back', 'application.withdrawn', 'application.shredded'));
--> statement-breakpoint
CREATE FUNCTION app_shred_shared_copies(p_limit integer, p_trace text) RETURNS integer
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
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.employer_listing = ''
  SET app.in_app_delivery = ''
  SET app.org_unverified = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  n integer;
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'shared_copies' THEN
    RAISE EXCEPTION 'shared copies need the system scope shared_copies' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.in_app_delivery', 'on', true);
  WITH due AS (
    SELECT id FROM shared_applications WHERE share_state = 'withdrawn' AND hold_until < current_date
     ORDER BY hold_until, id LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), gone AS (
    UPDATE shared_applications s SET share_state = 'shredded', enc_payload = NULL, payload_digest = NULL,
           wrapped_key = NULL, file_keys = '[]'::jsonb
      FROM due WHERE s.id = due.id RETURNING s.id, s.org_id
  )
  INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
    SELECT org_id, 'application.shredded', 'shared_application', id::text, p_trace FROM gone;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.in_app_delivery', '', true);
  RETURN n;
END $$;
--> statement-breakpoint
-- One statement reads the keys and the copies together (condition 4). A key of another shape is never
-- in the answer, so the worker leaves it alone.
CREATE FUNCTION app_unreferenced_shared_files(p_keys text[]) RETURNS SETOF text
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
  SET app.job_archive = ''
  SET app.invite_redeem = ''
  SET app.employer_listing = ''
  SET app.in_app_delivery = ''
  SET app.org_unverified = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'shared_copies' THEN
    RAISE EXCEPTION 'shared copies need the system scope shared_copies' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_keys IS NULL OR cardinality(p_keys) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 keys' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.in_app_delivery', 'on', true);
  RETURN QUERY
    SELECT f.k FROM (
      SELECT DISTINCT k FROM unnest(p_keys) k
       WHERE k ~ '^shared/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    ) f
     WHERE NOT EXISTS (
       SELECT 1 FROM shared_applications s
        WHERE s.id = split_part(f.k, '/', 3)::uuid AND s.file_keys ? f.k
     );
  PERFORM set_config('app.in_app_delivery', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_shred_shared_copies(integer, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_shred_shared_copies(integer, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_shred_shared_copies(integer, text) TO autopilot_worker;
--> statement-breakpoint
ALTER FUNCTION app_unreferenced_shared_files(text[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_unreferenced_shared_files(text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_unreferenced_shared_files(text[]) TO autopilot_worker;
