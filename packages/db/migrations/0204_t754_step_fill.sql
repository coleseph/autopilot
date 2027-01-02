-- T-754 part 3 (docs/design/T-754.md section 6, D16, D17; W2's build condition 5): what we keep when
-- we fill a step and the person sends. Expand only. Four user-owned tables, each with forced RLS in
-- this migration. None holds a label, a value or any text of a page: ids, counts, keys and times.
--
--   * step_fill_sessions: one open session per application, pinned to the system, tenant and job of
--     the form the person opened.
--   * step_fills: one row per press: the four counts and the sensitive keys filled (none today).
--   * step_fill_checks: a visible bot check or a block page was met for this application. Kept per
--     application, so a new session does not start fresh after a check.
--   * fill_notices_seen: the person read the notice that a site may save answers before Submit.
--   * app_fill_health(system): counts only, across users, for the monitor that closes a switch.
--> statement-breakpoint
CREATE TABLE "step_fill_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"system" text NOT NULL,
	"tenant" text NOT NULL,
	"job_ref" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_press_at" timestamp with time zone,
	"trusted_press_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"trace_id" text NOT NULL,
	CONSTRAINT "step_fill_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "step_fill_sessions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "step_fill_sessions_system_ck" CHECK ("system" in ('smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims')),
	CONSTRAINT "step_fill_sessions_tenant_ck" CHECK ("tenant" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
	CONSTRAINT "step_fill_sessions_job_ref_ck" CHECK ("job_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$'),
	CONSTRAINT "step_fill_sessions_ended_ck" CHECK (("ended_at" IS NULL) = ("ended_reason" IS NULL)),
	CONSTRAINT "step_fill_sessions_reason_ck" CHECK ("ended_reason" IS NULL OR "ended_reason" in ('site_confirmed', 'user_reported', 'check', 'blocked', 'closed_tab', 'off_tenant', 'permission_removed', 'timeout', 'stopped', 'superseded'))
);
--> statement-breakpoint
ALTER TABLE "step_fill_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "step_fill_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "step_fill_sessions_user_isolation" ON "step_fill_sessions" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "step_fill_sessions" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON "step_fill_sessions" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."system" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."tenant" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."job_ref" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."opened_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."last_press_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."trusted_press_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."ended_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."ended_reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_sessions"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
CREATE UNIQUE INDEX "step_fill_sessions_open_key" ON "step_fill_sessions" USING btree ("application_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "step_fill_sessions_application_idx" ON "step_fill_sessions" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX "step_fill_sessions_user_idx" ON "step_fill_sessions" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "step_fill_sessions_system_idx" ON "step_fill_sessions" USING btree ("system","opened_at");
--> statement-breakpoint
CREATE TABLE "step_fills" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"step_no" integer NOT NULL,
	"filled" integer NOT NULL,
	"had_value" integer NOT NULL,
	"yours" integer NOT NULL,
	"never_filled" integer NOT NULL,
	"s3_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"trace_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "step_fills_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "step_fills_session_id_step_fill_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."step_fill_sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "step_fills_step_ck" CHECK ("step_no" between 1 and 200),
	CONSTRAINT "step_fills_counts_ck" CHECK ("filled" between 0 and 1000 AND "had_value" between 0 and 1000 AND "yours" between 0 and 1000 AND "never_filled" between 0 and 1000),
	CONSTRAINT "step_fills_s3_ck" CHECK (cardinality("s3_keys") <= 20)
);
--> statement-breakpoint
ALTER TABLE "step_fills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "step_fills" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "step_fills_user_isolation" ON "step_fills" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "step_fills" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON "step_fills" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."session_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."step_no" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."filled" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."had_value" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."yours" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."never_filled" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."s3_keys" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fills"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
CREATE UNIQUE INDEX "step_fills_session_step_key" ON "step_fills" USING btree ("session_id","step_no");
--> statement-breakpoint
CREATE INDEX "step_fills_user_idx" ON "step_fills" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE "step_fill_checks" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "step_fill_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "step_fill_checks_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "step_fill_checks_kind_ck" CHECK ("kind" in ('check', 'blocked'))
);
--> statement-breakpoint
ALTER TABLE "step_fill_checks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "step_fill_checks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "step_fill_checks_user_isolation" ON "step_fill_checks" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "step_fill_checks" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON "step_fill_checks" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_checks"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_checks"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_checks"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_checks"."kind" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "step_fill_checks"."seen_at" IS 'class=S1 flags=';
--> statement-breakpoint
CREATE UNIQUE INDEX "step_fill_checks_application_key" ON "step_fill_checks" USING btree ("application_id");
--> statement-breakpoint
CREATE INDEX "step_fill_checks_user_idx" ON "step_fill_checks" USING btree ("user_id");
--> statement-breakpoint
CREATE TABLE "fill_notices_seen" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"system" text NOT NULL,
	"notice_version" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fill_notices_seen_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "fill_notices_seen_system_ck" CHECK ("system" in ('smartrecruiters', 'workable', 'paylocity', 'workday', 'taleo', 'oracle_recruiting', 'icims')),
	CONSTRAINT "fill_notices_seen_version_ck" CHECK ("notice_version" ~ '^fill-notice-v[0-9]{1,4}$')
);
--> statement-breakpoint
ALTER TABLE "fill_notices_seen" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "fill_notices_seen" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "fill_notices_seen_user_isolation" ON "fill_notices_seen" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "fill_notices_seen" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON "fill_notices_seen" TO autopilot_worker;
--> statement-breakpoint
CREATE UNIQUE INDEX "fill_notices_seen_key" ON "fill_notices_seen" USING btree ("user_id","system","notice_version");
--> statement-breakpoint
COMMENT ON COLUMN "fill_notices_seen"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_notices_seen"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_notices_seen"."system" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_notices_seen"."notice_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "fill_notices_seen"."seen_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- The monitor's reads: SELECT of these columns only, the definers' owner only, and only while the
-- health gate is on inside app_fill_health (the gate of the T-959 route health window).
GRANT SELECT ("id", "user_id", "system", "opened_at", "ended_reason") ON "step_fill_sessions" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "step_fill_sessions_fill_health_gate" ON "step_fill_sessions" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
GRANT SELECT ("session_id") ON "step_fills" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "step_fills_fill_health_gate" ON "step_fills" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.send_health', true) = 'on');
--> statement-breakpoint
-- Counts for the monitor, across users: numbers only, since the switch last changed. A session counts
-- only when at least one step was filled in it ("after a fill", design D16).
CREATE FUNCTION app_fill_health(p_system text)
  RETURNS TABLE (audience text, blocked boolean, tagged boolean, checks_since_open integer, day_sessions integer, day_check_sessions integer, day_check_people integer, week_sessions integer, week_check_sessions integer)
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
  SET app.drafted_recovery = ''
  SET app.employer_claims = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  sw "fill_switches"%ROWTYPE;
BEGIN
  PERFORM app_fill_check_system(p_system);
  SELECT * INTO sw FROM "fill_switches" s WHERE s."system" = p_system;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('app.send_health', 'on', true);
  RETURN QUERY
  WITH filled AS (
    SELECT s."id", s."user_id", s."opened_at", s."ended_reason"
      FROM "step_fill_sessions" s
     WHERE s."system" = p_system AND s."opened_at" >= sw."changed_at"
       AND EXISTS (SELECT 1 FROM "step_fills" f WHERE f."session_id" = s."id")
  )
  SELECT sw."audience",
         EXISTS (SELECT 1 FROM "step_fill_sessions" s WHERE s."system" = p_system AND s."opened_at" >= sw."changed_at" AND s."ended_reason" = 'blocked')
           OR EXISTS (SELECT 1 FROM "fill_pilot_results" r WHERE r."system" = p_system AND r."recorded_at" >= sw."changed_at" AND r."result" = 'blocked'),
         EXISTS (SELECT 1 FROM "fill_pilot_results" r WHERE r."system" = p_system AND r."recorded_at" >= sw."changed_at" AND r."result" = 'tagged'),
         (SELECT count(*) FROM filled WHERE "ended_reason" = 'check')::integer,
         (SELECT count(*) FROM filled WHERE "opened_at" >= now() - interval '24 hours')::integer,
         (SELECT count(*) FROM filled WHERE "opened_at" >= now() - interval '24 hours' AND "ended_reason" = 'check')::integer,
         (SELECT count(DISTINCT "user_id") FROM filled WHERE "opened_at" >= now() - interval '24 hours' AND "ended_reason" = 'check')::integer,
         (SELECT count(*) FROM filled WHERE "opened_at" >= now() - interval '7 days')::integer,
         (SELECT count(*) FROM filled WHERE "opened_at" >= now() - interval '7 days' AND "ended_reason" = 'check')::integer;
  PERFORM set_config('app.send_health', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_fill_health(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_fill_health(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_fill_health(text) TO autopilot_worker, autopilot_ops;
