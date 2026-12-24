-- CO-16 follow-up (TM-DSC-02): a staff member clears an automatic scam flag on a posting. Expand only;
-- 0085 is never edited.
--
-- app_posting_auto_clear (0085) is granted to no role on purpose: its system scope is caller-settable,
-- so no worker or app path may reach it. support_clear_posting_flag is the only way to run it: it needs
-- an active staff member (support or admin, from app.staff_id), a ticket reference and a reason from a
-- closed list, serialises one staff member's clears with an advisory lock, allows at most 20 clears an
-- hour per staff member, writes a user-less audit row (support.posting_flag_clear) in the same
-- transaction, and is executable by autopilot_support only. It opens the posting_review scope itself,
-- for the one call, and puts the previous scope back.
--
-- Who, why and the ticket are kept on the flag row (S1, meaningful only while auto_cleared_at is set;
-- the append-only audit row is the durable record). The hourly count reads them.
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_cleared_by" uuid;--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_cleared_ref" text;--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_cleared_reason" text;--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD CONSTRAINT "posting_report_flags_cleared_ck" CHECK (
  ("posting_report_flags"."auto_cleared_by" IS NULL AND "posting_report_flags"."auto_cleared_ref" IS NULL AND "posting_report_flags"."auto_cleared_reason" IS NULL)
  OR ("posting_report_flags"."auto_cleared_by" IS NOT NULL
     AND "posting_report_flags"."auto_cleared_ref" ~ '^[A-Za-z0-9-]{1,40}$'
     AND "posting_report_flags"."auto_cleared_reason" IN ('not_scam', 'legitimate_employer', 'false_signal', 'duplicate_review'))
);--> statement-breakpoint
-- app_posting_auto_clear (0085) is owned by whoever ran that migration; the support function runs as the
-- migrator and calls it, so the migrator owns both and holds the column rights they use.
ALTER FUNCTION app_posting_auto_clear(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("job_id", "auto_flagged_at", "auto_cleared_at", "auto_cleared_by"),
  UPDATE ("auto_cleared_at", "auto_cleared_by", "auto_cleared_ref", "auto_cleared_reason") ON "posting_report_flags" TO autopilot_migrator;--> statement-breakpoint
-- A support clear has no subject user, so its audit row needs user_id NULL, which the existing support
-- policy (user_id IS NOT NULL) refuses. A separate policy admits exactly this action and nothing else.
CREATE POLICY "audit_events_support_posting_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%' AND "action" = 'support.posting_flag_clear');--> statement-breakpoint
CREATE FUNCTION support_clear_posting_flag(p_job uuid, p_ticket text, p_reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  -- A support function owns the support gates, so it does not pin them.
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = ''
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
    INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
      VALUES (NULL, 'support:' || v_staff::text, 'support.posting_flag_clear', 'job', p_job::text,
              p_reason || ';ticket=' || p_ticket, nullif(current_setting('app.trace_id', true), ''));
  END IF;
  RETURN v_hit;
END $$;--> statement-breakpoint
ALTER FUNCTION support_clear_posting_flag(uuid, text, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION support_clear_posting_flag(uuid, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_clear_posting_flag(uuid, text, text) TO autopilot_support;--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_cleared_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_cleared_ref" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_cleared_reason" IS 'class=S1 flags=';
