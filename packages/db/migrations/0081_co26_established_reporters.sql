-- CO-26 (TM-DSC-02 hardening, expand only): a posting is flagged for review when three ESTABLISHED
-- accounts report it, not three accounts of any age. Throwaway accounts could otherwise flag any
-- job on their own. Established uses the same rule as the k>=5 exemplar promotion
-- (packages/intents/src/review.ts: ESTABLISHED_AFTER_DAYS = 14, ESTABLISHED_MIN_OBSERVATIONS = 10):
-- the first question observation is older than 14 days and there are at least 10 of them. The two
-- numbers below are tied to those constants by packages/db/src/established-drift.test.ts.
-- A report from a newer account is still stored and still hides the posting for that user; it
-- raises report_count (the raw total) but not established_count, which alone drives flagged_at.
-- Migration 0075 is never edited: this adds a column and replaces the trigger function.
ALTER TABLE "posting_report_flags" ADD COLUMN "established_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD CONSTRAINT "posting_report_flags_established_ck" CHECK ("posting_report_flags"."established_count" >= 0 AND "posting_report_flags"."established_count" <= "posting_report_flags"."report_count");--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."established_count" IS 'class=S0 flags=';--> statement-breakpoint
-- The definer reads the caller's own observation rows only (user_id = app_current_user_id()), so no
-- user can see another user's rows through it. The existing intent_catalog policy (0007) still
-- covers the review queue.
CREATE POLICY "question_observations_established_own_definer" ON "question_observations" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE FUNCTION app_user_is_established(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
AS $$
  SELECT coalesce(
    (SELECT min(o."created_at") < now() - interval '14 days' AND count(*) >= 10
       FROM "question_observations" o WHERE o."user_id" = p_user),
    false)
$$;--> statement-breakpoint
ALTER FUNCTION app_user_is_established(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_is_established(uuid) FROM PUBLIC;--> statement-breakpoint
-- Only the trigger function (owned by the migration role) calls it; nobody else may.
GRANT EXECUTE ON FUNCTION app_user_is_established(uuid) TO CURRENT_USER;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_posting_report_count() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
AS $$
DECLARE
  est integer := CASE WHEN app_user_is_established(NEW."user_id") THEN 1 ELSE 0 END;
BEGIN
  INSERT INTO "posting_report_flags" ("job_id", "report_count", "established_count", "flagged_at")
  VALUES (NEW."job_id", 1, est, NULL)
  ON CONFLICT ("job_id") DO UPDATE
    SET "report_count" = "posting_report_flags"."report_count" + 1,
        "established_count" = "posting_report_flags"."established_count" + est,
        "flagged_at" = CASE
          WHEN "posting_report_flags"."flagged_at" IS NULL
               AND "posting_report_flags"."established_count" + est >= 3
          THEN now() ELSE "posting_report_flags"."flagged_at" END;
  RETURN NULL;
END $$;--> statement-breakpoint
-- Backfill from existing reports under the same rule (a no-op where there are none). The
-- intent_catalog scope lets the definer read every reporter's observations for this one statement.
SELECT set_config('app.system_scope', 'intent_catalog', true);--> statement-breakpoint
UPDATE "posting_report_flags" f
  SET "established_count" = (
    SELECT count(*)::integer FROM "posting_reports" r
    WHERE r."job_id" = f."job_id" AND app_user_is_established(r."user_id"));--> statement-breakpoint
UPDATE "posting_report_flags"
  SET "flagged_at" = CASE WHEN "established_count" >= 3 THEN coalesce("flagged_at", now()) ELSE NULL END;--> statement-breakpoint
SELECT set_config('app.system_scope', '', true);
