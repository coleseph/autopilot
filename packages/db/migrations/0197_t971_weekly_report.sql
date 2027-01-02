-- T-971 part 4 (docs/design/T-971.md D6): the source finder's weekly report. Expand only.
--
-- source_finder_reports: one row per week (Monday, UTC) with that week's figures: sources added and
-- rejected by finder and reason, duplicates, the dead share of boards accepted in the last 90 days,
-- and each finder's budget use. Counts only: no address, no company and no user. Kept, so the dead
-- share of one week can be compared with the week before (the alarm needs two weeks in a row) and
-- the console can show the history. Global, so no RLS; the worker writes it, analytics reads it.
--
-- support_source_finder_reports(limit): admin role only, the latest reports for the console's
-- read-only page. It reads the one table above and nothing else.
CREATE TABLE "source_finder_reports" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"week_start" date NOT NULL,
	"figures" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_finder_reports_figures_object" CHECK (jsonb_typeof("source_finder_reports"."figures") = 'object'),
	CONSTRAINT "source_finder_reports_week_is_monday" CHECK (extract(isodow FROM "source_finder_reports"."week_start") = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "source_finder_reports_week_key" ON "source_finder_reports" USING btree ("week_start");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "source_finder_reports" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "week_start", "figures", "created_at") ON "source_finder_reports" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ON "source_finder_reports" TO autopilot_migrator;
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_reports"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_reports"."week_start" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_reports"."figures" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_reports"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE FUNCTION support_source_finder_reports(p_limit integer)
  RETURNS TABLE (week_start date, figures jsonb, created_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = ''
  SET app.send_pilot = '' SET app.send_health = '' SET app.crawl_demand = ''
  SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = ''
  SET app.drafted_recovery = '' SET app.employer_claims = '' SET app.employer_listing = '' SET app.mail_gate = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support identity required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
   WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" = 'admin';
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active administrator is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT r."week_start", r."figures", r."created_at"
      FROM "source_finder_reports" r
     ORDER BY r."week_start" DESC
     LIMIT least(greatest(p_limit, 1), 52);
END $$;
--> statement-breakpoint
ALTER FUNCTION support_source_finder_reports(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION support_source_finder_reports(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_source_finder_reports(integer) TO autopilot_support;
--> statement-breakpoint
-- The checker asks which registry companies have a squashed name (T-971 part 3's
-- registryCompaniesNamed); without this every accepted board reads the whole companies table.
CREATE INDEX IF NOT EXISTS "companies_squashed_name_idx"
  ON "companies" (regexp_replace(lower("normalized_name"), '[^[:alnum:]]', '', 'g'));
