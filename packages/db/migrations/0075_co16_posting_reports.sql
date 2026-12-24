-- CO-16 part 1 (TM-DSC-02): a user's report of a bad posting. Expand only.
--
-- posting_reports: one row per user per job (unique), a closed reason and an optional note of at
-- most 500 characters. User-owned, RLS on user_id. A report hides the posting for that user.
-- posting_report_flags: a global counter row per reported job, kept by the trigger below. It holds
-- a count and the time the third distinct user reported the posting, no user id. Nothing here
-- deletes a posting; flagged_at only queues it for human review.
CREATE TABLE "posting_report_flags" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"job_id" uuid NOT NULL,
	"report_count" integer NOT NULL,
	"flagged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_report_flags_count_ck" CHECK ("posting_report_flags"."report_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "posting_reports" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_reports_reason_ck" CHECK ("posting_reports"."reason" in ('scam', 'fake_company', 'asks_for_payment', 'other')),
	CONSTRAINT "posting_reports_note_ck" CHECK ("posting_reports"."note" is null or char_length("posting_reports"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "posting_report_flags" ADD CONSTRAINT "posting_report_flags_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_reports" ADD CONSTRAINT "posting_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_reports" ADD CONSTRAINT "posting_reports_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "posting_report_flags_job_key" ON "posting_report_flags" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "posting_reports_user_job_key" ON "posting_reports" USING btree ("user_id","job_id");--> statement-breakpoint
CREATE INDEX "posting_reports_job_idx" ON "posting_reports" USING btree ("job_id");
--> statement-breakpoint
CREATE TRIGGER "posting_reports_set_updated_at" BEFORE UPDATE ON "posting_reports" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "posting_report_flags_set_updated_at" BEFORE UPDATE ON "posting_report_flags" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
-- posting_reports is user-owned: RLS on user_id, a user reads and writes only their own rows.
ALTER TABLE "posting_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "posting_reports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "posting_reports_user_isolation" ON "posting_reports" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
-- No DELETE grant: the trigger only increments, so a user who could delete and re-report could
-- raise the count alone. A user's deletion still removes their rows through the FK cascade.
GRANT SELECT, INSERT ON "posting_reports" TO autopilot_app, autopilot_worker;--> statement-breakpoint
-- posting_report_flags is global (a count and a timestamp, no user id): readable by both roles,
-- written only by the trigger below, which runs as the migrator.
GRANT SELECT ON "posting_report_flags" TO autopilot_app, autopilot_worker;--> statement-breakpoint
-- One new report row is one new distinct user (the unique index), so the count is a plain
-- increment and no function ever reads across users. The posting is flagged for review when the
-- third distinct user reports it (k = 3, docs/security TM-DSC-02); it is never deleted. The SET
-- list pins every definer gate to '' (definer-gates.int.test.ts).
CREATE FUNCTION app_posting_report_count() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = ''
AS $$
BEGIN
  INSERT INTO "posting_report_flags" ("job_id", "report_count", "flagged_at")
  VALUES (NEW."job_id", 1, NULL)
  ON CONFLICT ("job_id") DO UPDATE
    SET "report_count" = "posting_report_flags"."report_count" + 1,
        "flagged_at" = CASE
          WHEN "posting_report_flags"."flagged_at" IS NULL AND "posting_report_flags"."report_count" + 1 >= 3
          THEN now() ELSE "posting_report_flags"."flagged_at" END;
  RETURN NULL;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_posting_report_count() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "posting_reports_count" AFTER INSERT ON "posting_reports" FOR EACH ROW EXECUTE FUNCTION app_posting_report_count();--> statement-breakpoint
COMMENT ON TABLE "posting_reports" IS 'owner=user item=T-301';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."note" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_reports"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON TABLE "posting_report_flags" IS 'owner=global item=T-301';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."report_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."flagged_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "posting_report_flags"."updated_at" IS 'class=S0 flags=';
