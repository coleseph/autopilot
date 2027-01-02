-- T-969 part 3d (docs/design/T-969.md section 6 and review condition 3): the hiring stage an employer
-- gives an application it received, and how the candidate's tracker hears of it. Expand only.
--
-- - employer_application_stages: one row per copy, the employer's own. It names no user and no
--   application.
-- - employer_set_stage writes the stage, the audit row and one outbox row for the candidate-side worker,
--   which decides through transition() whether the application moves. The payload holds the copy id and
--   the stage; the row's user comes from the candidate's receipt, and the employer never sees it.
--> statement-breakpoint
CREATE TABLE "employer_application_stages" (
	"copy_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"changes" integer DEFAULT 1 NOT NULL,
	"changed_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_application_stages_stage_ck" CHECK ("stage" IN ('reviewing', 'interview', 'offer', 'rejected')),
	CONSTRAINT "employer_application_stages_changes_ck" CHECK ("changes" BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "employer_application_stages" ADD CONSTRAINT "employer_application_stages_copy_id_shared_applications_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."shared_applications"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_application_stages" ADD CONSTRAINT "employer_application_stages_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_application_stages" ADD CONSTRAINT "employer_application_stages_changed_by_employer_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "employer_application_stages_org_idx" ON "employer_application_stages" USING btree ("org_id");
--> statement-breakpoint
CREATE INDEX "employer_application_stages_changed_by_idx" ON "employer_application_stages" USING btree ("changed_by");
--> statement-breakpoint
CREATE TRIGGER "employer_application_stages_set_updated_at" BEFORE UPDATE ON "employer_application_stages" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "employer_application_stages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_application_stages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "employer_application_stages" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_application_stages_employer" ON "employer_application_stages" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING ("org_id" = app_current_employer_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ("stage", "changes", "changed_by") ON "employer_application_stages" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_application_stages_definer" ON "employer_application_stages" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING ("org_id" = app_current_employer_org()) WITH CHECK ("org_id" = app_current_employer_org());
--> statement-breakpoint
-- Whose application a copy is: the receipt of this organisation's own copy, only while the function runs.
CREATE POLICY "application_receipts_employer_stage" ON "application_receipts" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.employer_stage', true), '') = 'on'
         AND EXISTS (SELECT 1 FROM shared_applications s WHERE s.id = copy_id AND s.org_id = app_current_employer_org()));
--> statement-breakpoint
CREATE POLICY "outbox_employer_stage_insert" ON "outbox" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (coalesce(current_setting('app.employer_stage', true), '') = 'on' AND "topic" = 'employer_stage.changed' AND "status" = 'pending');
--> statement-breakpoint
-- Returns `changed`, `unchanged`, `too_many_changes` or `not_found` (unknown, another organisation's,
-- withdrawn, or this organisation is not verified: one answer for all four).
CREATE FUNCTION employer_set_stage(p_copy uuid, p_stage text, p_trace text) RETURNS text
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
  SET app.employer_listing = ''
  SET app.in_app_delivery = ''
  SET app.org_unverified = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_stage = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.mail_gate = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_actor uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_user uuid;
  v_old record;
  v_n integer := 1;
BEGIN
  IF v_org IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('reviewing', 'interview', 'offer', 'rejected') THEN
    RAISE EXCEPTION 'unknown stage' USING ERRCODE = 'check_violation';
  END IF;
  -- Two people on one copy take turns, so each change has its own number.
  PERFORM pg_advisory_xact_lock(hashtextextended('employer_stage:' || p_copy::text, 0));
  PERFORM set_config('app.employer_stage', 'on', true);
  SELECT r.user_id INTO v_user
    FROM shared_applications s JOIN application_receipts r ON r.copy_id = s.id
   WHERE s.id = p_copy AND s.org_id = v_org AND s.share_state = 'shared'
     AND EXISTS (SELECT 1 FROM employer_orgs o WHERE o.id = v_org AND o.verification_status = 'verified');
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  SELECT e.stage, e.changes INTO v_old FROM employer_application_stages e WHERE e.copy_id = p_copy;
  IF FOUND THEN
    IF v_old.stage = p_stage THEN
      RETURN 'unchanged';
    END IF;
    IF v_old.changes >= 50 THEN
      RETURN 'too_many_changes';
    END IF;
    v_n := v_old.changes + 1;
    UPDATE employer_application_stages SET stage = p_stage, changes = v_n, changed_by = v_actor WHERE copy_id = p_copy;
  ELSE
    INSERT INTO employer_application_stages (copy_id, org_id, stage, changed_by) VALUES (p_copy, v_org, p_stage, v_actor);
  END IF;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_actor, 'application.stage.' || p_stage, 'shared_application', p_copy::text, p_trace);
  INSERT INTO outbox (user_id, topic, payload, idempotency_key, status)
    VALUES (v_user, 'employer_stage.changed', jsonb_build_object('copyId', p_copy, 'stage', p_stage),
            'employer_stage.changed:' || p_copy::text || ':' || v_n::text, 'pending');
  PERFORM set_config('app.employer_stage', '', true);
  RETURN 'changed';
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_set_stage(uuid, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_set_stage(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_set_stage(uuid, text, text) TO autopilot_employer;
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."copy_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."org_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."stage" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."changes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."changed_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_application_stages"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- The new gate is pinned on every definer function that exists.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.employer_stage = ''''', r.fn);
  END LOOP;
END $$;
