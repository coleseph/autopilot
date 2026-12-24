-- CO-16 part 2 (TM-DSC-02): an automatic scam flag on a posting. Expand only; 0075 and 0081 are
-- never edited.
--
-- The flag is separate from the user reports on purpose: report_count and established_count stay
-- the number of real reporters, and flagged_at stays the user-report review mark. The automatic
-- flag has its own columns: auto_signals (closed signal codes, never posting text), auto_flagged_at,
-- auto_cleared_at (a reviewer cleared it) and auto_content_hash (the posting content that was
-- scored). The feed hides a job only while it is auto-flagged and not cleared. A cleared job is not
-- flagged again for the same content hash, and an edited posting (new hash) is scored again.
--
-- A flag row can now exist with no reports, so the count check allows report_count = 0 when the row
-- is an automatic flag. jobs.scam_scored_hash remembers which content hash the score was computed
-- for, so the scoring pass picks up new and edited postings only.
--
-- Writes go through two SECURITY DEFINER functions owned by the role that owns the table, like the
-- report trigger function in 0075 (the workers have SELECT only on posting_report_flags): app_posting_auto_flag (system scope `discovery`, no user)
-- and app_posting_auto_clear (system scope `posting_review`, no user). Both pin every definer gate
-- (definer-gates.int.test.ts), validate their arguments, and return a result token only.
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_signals" text[];--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_cleared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD COLUMN "auto_content_hash" text;--> statement-breakpoint
ALTER TABLE "posting_report_flags" DROP CONSTRAINT "posting_report_flags_count_ck";--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD CONSTRAINT "posting_report_flags_count_ck" CHECK ("posting_report_flags"."report_count" >= 1 OR "posting_report_flags"."auto_flagged_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD CONSTRAINT "posting_report_flags_auto_ck" CHECK (
  ("posting_report_flags"."auto_flagged_at" IS NULL
     AND "posting_report_flags"."auto_signals" IS NULL
     AND "posting_report_flags"."auto_cleared_at" IS NULL
     AND "posting_report_flags"."auto_content_hash" IS NULL)
  OR ("posting_report_flags"."auto_flagged_at" IS NOT NULL
     AND "posting_report_flags"."auto_content_hash" IS NOT NULL
     AND cardinality("posting_report_flags"."auto_signals") BETWEEN 1 AND 5
     AND "posting_report_flags"."auto_signals" <@ ARRAY['payment_request', 'off_platform_contact', 'apply_host_mismatch', 'pay_above_band', 'free_mail_contact']::text[])
);--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "scam_scored_hash" text;--> statement-breakpoint
CREATE INDEX "jobs_scam_pending_idx" ON "jobs" USING btree ("first_seen_at") WHERE "jobs"."closed_at" IS NULL AND "jobs"."content_hash" IS NOT NULL AND "jobs"."scam_scored_hash" IS DISTINCT FROM "jobs"."content_hash";--> statement-breakpoint
GRANT SELECT ("scam_scored_hash") ON "jobs" TO autopilot_analytics;--> statement-breakpoint
CREATE FUNCTION app_posting_auto_flag(p_job uuid, p_hash text, p_signals text[]) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = '' SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
DECLARE
  flag "posting_report_flags"%ROWTYPE;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'discovery' THEN
    RAISE EXCEPTION 'automatic posting flag needs system scope discovery and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_job IS NULL OR p_hash IS NULL OR char_length(p_hash) NOT BETWEEN 1 AND 128 OR p_signals IS NULL
     OR cardinality(p_signals) > 5
     OR NOT (p_signals <@ ARRAY['payment_request', 'off_platform_contact', 'apply_host_mismatch', 'pay_above_band', 'free_mail_contact']::text[]) THEN
    RAISE EXCEPTION 'automatic posting flag arguments are not valid' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO flag FROM "posting_report_flags" WHERE "job_id" = p_job FOR UPDATE;

  IF cardinality(p_signals) = 0 THEN
    -- Scored clean (or edited into something clean): take an automatic flag back. A row that only
    -- existed for the automatic flag goes away; one with real reports keeps its counts.
    IF NOT FOUND OR flag."auto_flagged_at" IS NULL THEN RETURN 'none'; END IF;
    IF flag."report_count" = 0 THEN
      DELETE FROM "posting_report_flags" WHERE "id" = flag."id";
    ELSE
      UPDATE "posting_report_flags"
         SET "auto_signals" = NULL, "auto_flagged_at" = NULL, "auto_cleared_at" = NULL, "auto_content_hash" = NULL
       WHERE "id" = flag."id";
    END IF;
    RETURN 'retracted';
  END IF;

  IF FOUND AND flag."auto_content_hash" IS NOT DISTINCT FROM p_hash AND flag."auto_flagged_at" IS NOT NULL THEN
    -- The same content again: a reviewer's clear stands, and a standing flag is not stamped twice.
    RETURN CASE WHEN flag."auto_cleared_at" IS NULL THEN 'unchanged' ELSE 'cleared' END;
  END IF;
  INSERT INTO "posting_report_flags" ("job_id", "report_count", "auto_signals", "auto_flagged_at", "auto_content_hash")
  VALUES (p_job, 0, p_signals, now(), p_hash)
  ON CONFLICT ("job_id") DO UPDATE
    SET "auto_signals" = EXCLUDED."auto_signals",
        "auto_flagged_at" = now(),
        "auto_cleared_at" = NULL,
        "auto_content_hash" = EXCLUDED."auto_content_hash";
  RETURN 'flagged';
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_posting_auto_flag(uuid, text, text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_posting_auto_flag(uuid, text, text[]) TO autopilot_worker;--> statement-breakpoint
CREATE FUNCTION app_posting_auto_clear(p_job uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = '' SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
DECLARE
  hit integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'posting_review' THEN
    RAISE EXCEPTION 'clearing an automatic posting flag needs system scope posting_review and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_job IS NULL THEN
    RAISE EXCEPTION 'job id is required' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "posting_report_flags" SET "auto_cleared_at" = now()
   WHERE "job_id" = p_job AND "auto_flagged_at" IS NOT NULL AND "auto_cleared_at" IS NULL;
  GET DIAGNOSTICS hit = ROW_COUNT;
  RETURN hit > 0;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_posting_auto_clear(uuid) FROM PUBLIC;--> statement-breakpoint
-- Deliberately no GRANT: the system scope is caller-settable, so a worker path must never be able to
-- clear a scam flag. Only the owner can run it until the ops CLI (staff id, ticket, audit row, per-staff
-- limit, like support_clear_account_flag) grants it to a support-only role.--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_signals" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_flagged_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_cleared_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."auto_content_hash" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."scam_scored_hash" IS 'class=S0 flags=';
