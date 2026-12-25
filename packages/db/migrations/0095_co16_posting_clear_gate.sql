-- CO-16 follow-up (watchdog, #512): gate the user-less support audit policy on its own GUC.
-- Expand only. audit_events_support_posting_insert (0088) admitted a user-less support row to the
-- migrator role on action alone. It now also needs app.posting_clear = 'on', which only
-- support_clear_posting_flag sets, for the one INSERT; every other definer function pins it to ''.
DROP POLICY "audit_events_support_posting_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_support_posting_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%' AND "action" = 'support.posting_flag_clear'
    AND current_setting('app.posting_clear', true) = 'on');--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_clear_posting_flag(p_job uuid, p_ticket text, p_reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  -- A support function owns the support gates, so it does not pin them.
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_recent integer;
  v_prev_scope text;
  v_hit boolean;
BEGIN
  IF p_job IS NULL THEN
    RAISE EXCEPTION 'a posting id is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('not_scam', 'legitimate_employer', 'false_signal', 'duplicate_review') THEN
    RAISE EXCEPTION 'a clear reason from the list is required' USING ERRCODE = 'check_violation';
  END IF;
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support identity required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
   WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Serialize one staff member's clears so parallel calls cannot each pass the limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('support_clear_posting_flag:' || v_staff::text, 0));
  -- The count reads the flag rows still cleared; a posting flagged again on an edit drops out of it,
  -- which only happens on a fresh signal.
  SELECT count(*) INTO v_recent FROM "posting_report_flags" f
   WHERE f."auto_cleared_by" = v_staff AND f."auto_cleared_at" > now() - interval '1 hour';
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'too many posting flag clears this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_prev_scope := coalesce(current_setting('app.system_scope', true), '');
  PERFORM set_config('app.system_scope', 'posting_review', true);
  v_hit := app_posting_auto_clear(p_job);
  PERFORM set_config('app.system_scope', v_prev_scope, true);
  IF v_hit THEN
    UPDATE "posting_report_flags"
       SET "auto_cleared_by" = v_staff, "auto_cleared_ref" = p_ticket, "auto_cleared_reason" = p_reason
     WHERE "job_id" = p_job;
    -- The audit policy admits this row only while the gate is open, and only inside this function.
    PERFORM set_config('app.posting_clear', 'on', true);
    INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
      VALUES (NULL, 'support:' || v_staff::text, 'support.posting_flag_clear', 'job', p_job::text,
              p_reason || ';ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
    PERFORM set_config('app.posting_clear', '', true);
  END IF;
  RETURN v_hit;
END $$;--> statement-breakpoint
-- The new gate is pinned on every definer function, this one included (its body opens it on purpose).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.posting_clear = ''''', r.fn);
  END LOOP;
END $$;
