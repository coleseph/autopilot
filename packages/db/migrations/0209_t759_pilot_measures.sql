-- T-759 AC 8: what a watched runner attempt cost. One row an attempt: the minutes the task ran,
-- the size of the runner image it ran from, and the check it met. Numbers and closed words only:
-- no person, no employer, no answer. The attempt id links it to the watched run (send_pilot_runs).
-- The gate that opens a route (send_route_record_complete) does not read this table.
CREATE TABLE "send_pilot_run_measures" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"ats" text NOT NULL,
	"route" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"runner_minutes" numeric(6, 2) NOT NULL,
	"image_bytes" bigint NOT NULL,
	"check_met" text NOT NULL,
	"recorded_by" text NOT NULL,
	"trace_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "send_pilot_run_measures_ats_ck" CHECK ("ats" in ('greenhouse', 'lever', 'ashby')),
	CONSTRAINT "send_pilot_run_measures_route_ck" CHECK ("route" = 'runner'),
	CONSTRAINT "send_pilot_run_measures_minutes_ck" CHECK ("runner_minutes" >= 0 AND "runner_minutes" <= 1440),
	CONSTRAINT "send_pilot_run_measures_image_ck" CHECK ("image_bytes" > 0 AND "image_bytes" <= 21474836480),
	CONSTRAINT "send_pilot_run_measures_check_ck" CHECK ("check_met" in ('none', 'captcha', 'email_code', 'login_wall', 'other'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "send_pilot_run_measures_attempt_once" ON "send_pilot_run_measures" ("attempt_id");--> statement-breakpoint
CREATE INDEX "send_pilot_run_measures_route_idx" ON "send_pilot_run_measures" ("ats", "route", "recorded_at");--> statement-breakpoint
CREATE TRIGGER "send_pilot_run_measures_append_only" BEFORE UPDATE OR DELETE ON "send_pilot_run_measures" FOR EACH ROW EXECUTE FUNCTION app_send_pilot_append_only();--> statement-breakpoint
-- As for the other pilot tables: no role but the definers' owner touches it.
REVOKE ALL ON "send_pilot_run_measures" FROM PUBLIC;--> statement-breakpoint
ALTER TABLE "send_pilot_run_measures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "send_pilot_run_measures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT ON "send_pilot_run_measures" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "send_pilot_run_measures_definers" ON "send_pilot_run_measures" FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true);--> statement-breakpoint
-- The recorder reads when the attempt began, next to the columns migration 0107 already opened.
GRANT SELECT ("created_at", "channel") ON "auto_attempts" TO autopilot_migrator;--> statement-breakpoint
-- The recorder's audit row, as narrow as the pilot's other ones (migration 0107).
CREATE POLICY "audit_events_pilot_measure_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%' AND "action" = 'send_pilot.measure_recorded');
--> statement-breakpoint
CREATE FUNCTION app_record_pilot_measure(p_attempt uuid, p_image_bytes bigint, p_staff uuid, p_trace text)
  RETURNS numeric
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_listing = '' SET app.mail_gate = ''
AS $$
DECLARE
  v_owner uuid := (SELECT "pilot_user_id" FROM "send_pilot_owner");
  v_att record;
  v_ats text;
  v_minutes numeric(6, 2);
  v_check text;
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  IF p_image_bytes IS NULL OR p_image_bytes <= 0 OR p_image_bytes > 21474836480 THEN
    RAISE EXCEPTION 'the runner image size in bytes is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'no pilot owner is set' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.send_pilot', 'on', true);
  SELECT "target_host", "state", "result", "settled_at", "created_at", "channel"
    INTO v_att FROM "auto_attempts" WHERE "id" = p_attempt AND "user_id" = v_owner;
  IF NOT FOUND THEN
    PERFORM set_config('app.send_pilot', '', true);
    RAISE EXCEPTION 'not an attempt of the pilot owner' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.send_pilot', '', true);
  IF v_att."channel" <> 'runner' THEN
    RAISE EXCEPTION 'only a runner attempt has a task to measure' USING ERRCODE = 'check_violation';
  END IF;
  IF v_att."state" <> 'settled' OR v_att."settled_at" IS NULL THEN
    RAISE EXCEPTION 'the attempt has not ended' USING ERRCODE = 'check_violation';
  END IF;
  v_ats := app_send_ats_of_host(v_att."target_host");
  IF v_ats IS NULL THEN
    RAISE EXCEPTION 'the attempt is not on a supported hiring system' USING ERRCODE = 'check_violation';
  END IF;
  v_minutes := round((greatest(extract(epoch FROM v_att."settled_at" - v_att."created_at"), 0) / 60)::numeric, 2);
  -- The runner reports a check as one of four words; anything else is not copied.
  v_check := coalesce(v_att."result" ->> 'challenge', 'none');
  IF v_check NOT IN ('none', 'captcha', 'email_code', 'login_wall', 'other') THEN
    v_check := 'other';
  END IF;
  INSERT INTO "send_pilot_run_measures" ("ats", "route", "attempt_id", "runner_minutes", "image_bytes", "check_met", "recorded_by", "trace_id")
    VALUES (v_ats, 'runner', p_attempt, v_minutes, p_image_bytes, v_check, 'support:' || p_staff::text, p_trace);
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (NULL, 'support:' || p_staff::text, 'send_pilot.measure_recorded', 'auto_attempt', p_attempt::text, 'pilot', p_trace);
  RETURN v_minutes;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_record_pilot_measure(uuid, bigint, uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_record_pilot_measure(uuid, bigint, uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_record_pilot_measure(uuid, bigint, uuid, text) TO autopilot_ops;--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."attempt_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."runner_minutes" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."image_bytes" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."check_met" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."recorded_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."trace_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "send_pilot_run_measures"."recorded_at" IS 'class=S0 flags=';
