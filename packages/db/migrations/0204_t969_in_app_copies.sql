-- T-969 part 2a (docs/design/T-969.md sections 5 to 7 and 12): the copy an employer receives, the
-- candidate's receipt, and the only functions that write or read them. Expand only.
--
-- - shared_applications (shared side): one row per application, ciphertext and names only. No role holds
--   a grant on it, and it holds no user id and no application id: only the candidate's receipt says
--   which application a copy came from, and it is what keeps the copy single. Its id is random (v4): a time-ordered id would tell the employer the exact moment
--   of the send, and the employer sees a date only (D14).
-- - application_receipts (candidate side): what the candidate sent. Row-level security by user;
--   written only by the delivery function.
-- - app_deliver_in_app: writes both, once. It reads the database for everything it can check: the
--   application is this user's, `start_submit` was applied in this very transaction (condition 10),
--   the job is listed with this form version live, the organisation is verified (AC 6), and the
--   environment rule of D9 (AC 5). A refusal is an exception, so the send that called it rolls back.
-- - app_withdraw_shared, and a trigger on the receipt: the copy closes when the candidate withdraws,
--   and also when the receipt goes for any other reason (the application or the account is deleted),
--   so no deletion path can forget it.
-- - employer_list_applications and employer_read_application: the employer's only reads. Each audits
--   in the same call, and both refuse an unverified organisation.
-- - candidate_copy_reads: the days on which the employer opened the copy, with no name.
-- - deploy_environment and app_deploy_env(): which environment this database serves, recorded by every
--   migrate run. No row means "not prod" (condition 1).
-- - employer_orgs.is_test, set by staff only, and terms_version, accepted by an owner.
-- - app_in_app_recipient: what the send check needs to know about the organisation.
-- - app_employer_org_unverified: tells candidates when an organisation loses its verification (AC 7).
--> statement-breakpoint
CREATE TABLE "deploy_environment" (
	"singleton" boolean DEFAULT true NOT NULL,
	"env" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deploy_environment_pk" PRIMARY KEY ("singleton"),
	CONSTRAINT "deploy_environment_singleton_ck" CHECK ("singleton"),
	CONSTRAINT "deploy_environment_env_ck" CHECK ("env" IN ('dev', 'staging', 'prod'))
);
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD COLUMN "is_test" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD COLUMN "terms_version" integer;
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD COLUMN "terms_accepted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD COLUMN "terms_accepted_by" uuid;
--> statement-breakpoint
ALTER TABLE "employer_orgs" ADD CONSTRAINT "employer_orgs_terms_ck" CHECK (("terms_version" IS NULL) = ("terms_accepted_at" IS NULL) AND ("terms_version" IS NULL) = ("terms_accepted_by" IS NULL) AND "terms_version" >= 1);
--> statement-breakpoint
CREATE TABLE "shared_applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"form_version_id" uuid NOT NULL,
	"share_state" text DEFAULT 'shared' NOT NULL,
	"candidate_name" text NOT NULL,
	"received_on" date NOT NULL,
	"hold_until" date NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"enc_payload" bytea,
	"payload_digest" text,
	"wrapped_key" bytea,
	"file_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_applications_id_ck" CHECK (substring("id"::text from 15 for 1) = '4'),
	CONSTRAINT "shared_applications_state_ck" CHECK ("share_state" IN ('shared', 'withdrawn', 'shredded')),
	CONSTRAINT "shared_applications_name_ck" CHECK (length(btrim("candidate_name")) BETWEEN 1 AND 200),
	CONSTRAINT "shared_applications_hold_ck" CHECK ("hold_until" >= "received_on"),
	CONSTRAINT "shared_applications_withdrawn_ck" CHECK ("share_state" <> 'withdrawn' OR "withdrawn_at" IS NOT NULL),
	CONSTRAINT "shared_applications_content_ck" CHECK (("share_state" = 'shredded') = ("enc_payload" IS NULL) AND ("enc_payload" IS NULL) = ("wrapped_key" IS NULL) AND ("enc_payload" IS NULL) = ("payload_digest" IS NULL)),
	CONSTRAINT "shared_applications_size_ck" CHECK (octet_length("enc_payload") <= 2097152 AND octet_length("wrapped_key") <= 1024),
	CONSTRAINT "shared_applications_digest_ck" CHECK ("payload_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "shared_applications_files_ck" CHECK (jsonb_typeof("file_keys") = 'array' AND jsonb_array_length("file_keys") <= 5)
);
--> statement-breakpoint
CREATE TABLE "application_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"copy_id" uuid NOT NULL,
	"org_name" text NOT NULL,
	"job_title" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"payload_digest" text NOT NULL,
	"shared_fields" jsonb NOT NULL,
	"draft_version" integer NOT NULL,
	"validator_version" text NOT NULL,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_receipts_application_key" UNIQUE ("application_id"),
	CONSTRAINT "application_receipts_copy_key" UNIQUE ("copy_id"),
	CONSTRAINT "application_receipts_fields_ck" CHECK (jsonb_typeof("shared_fields") = 'array' AND pg_column_size("shared_fields") <= 65536),
	CONSTRAINT "application_receipts_version_ck" CHECK ("draft_version" >= 1),
	CONSTRAINT "application_receipts_actor_ck" CHECK ("actor" IN ('user', 'worker'))
);
--> statement-breakpoint
ALTER TABLE "shared_applications" ADD CONSTRAINT "shared_applications_job_fk" FOREIGN KEY ("job_id", "org_id") REFERENCES "public"."employer_jobs"("id", "org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shared_applications" ADD CONSTRAINT "shared_applications_form_fk" FOREIGN KEY ("form_version_id", "job_id") REFERENCES "public"."employer_form_versions"("id", "job_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "application_receipts" ADD CONSTRAINT "application_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "application_receipts" ADD CONSTRAINT "application_receipts_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "shared_applications_job_idx" ON "shared_applications" USING btree ("job_id", "org_id", "received_on", "id");
--> statement-breakpoint
CREATE INDEX "shared_applications_form_idx" ON "shared_applications" USING btree ("form_version_id", "job_id");
--> statement-breakpoint
CREATE INDEX "shared_applications_hold_idx" ON "shared_applications" USING btree ("hold_until") WHERE "share_state" = 'withdrawn';
--> statement-breakpoint
CREATE INDEX "application_receipts_user_idx" ON "application_receipts" USING btree ("user_id");
--> statement-breakpoint
CREATE TRIGGER "shared_applications_set_updated_at" BEFORE UPDATE ON "shared_applications" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "application_receipts_set_updated_at" BEFORE UPDATE ON "application_receipts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
-- What was sent never changes: a copy only closes (shared, withdrawn, shredded, in that order), and a
-- receipt only gains its withdrawal time.
CREATE FUNCTION app_shared_application_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.job_id, NEW.form_version_id, NEW.candidate_name, NEW.received_on, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.job_id, OLD.form_version_id, OLD.candidate_name, OLD.received_on, OLD.created_at)
     OR NOT ((OLD.share_state = 'shared' AND NEW.share_state = 'withdrawn') OR (OLD.share_state = 'withdrawn' AND NEW.share_state = 'shredded')) THEN
    RAISE EXCEPTION 'a shared application is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.share_state = 'withdrawn' AND (NEW.enc_payload, NEW.payload_digest, NEW.wrapped_key, NEW.file_keys)
     IS DISTINCT FROM (OLD.enc_payload, OLD.payload_digest, OLD.wrapped_key, OLD.file_keys) THEN
    RAISE EXCEPTION 'a shared application is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "shared_applications_guard" BEFORE UPDATE ON "shared_applications" FOR EACH ROW EXECUTE FUNCTION app_shared_application_guard();
--> statement-breakpoint
CREATE FUNCTION app_application_receipt_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
     OR (to_jsonb(NEW) - 'withdrawn_at' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'withdrawn_at' - 'updated_at') THEN
    RAISE EXCEPTION 'a receipt is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "application_receipts_guard" BEFORE UPDATE ON "application_receipts" FOR EACH ROW EXECUTE FUNCTION app_application_receipt_guard();
--> statement-breakpoint
ALTER TABLE "deploy_environment" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deploy_environment" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shared_applications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shared_applications" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "application_receipts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "application_receipts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "deploy_environment" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "deploy_environment_definer" ON "deploy_environment" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT ON "shared_applications" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("share_state", "withdrawn_at") ON "shared_applications" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "shared_applications_delivery" ON "shared_applications" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on') WITH CHECK (coalesce(current_setting('app.in_app_delivery', true), '') = 'on');
--> statement-breakpoint
-- An employer function sees its own organisation's copies only.
CREATE POLICY "shared_applications_employer" ON "shared_applications" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (org_id = app_current_employer_org());
--> statement-breakpoint
GRANT SELECT ON "application_receipts" TO autopilot_app, autopilot_worker;
--> statement-breakpoint
-- The policy is the usual one; the grant is SELECT only, so neither role can write a receipt.
CREATE POLICY "application_receipts_user_isolation" ON "application_receipts" AS PERMISSIVE FOR ALL TO autopilot_app, autopilot_worker
  USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT ON "application_receipts" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("withdrawn_at") ON "application_receipts" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "application_receipts_delivery" ON "application_receipts" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND "user_id" = app_current_user_id()) WITH CHECK (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND "user_id" = app_current_user_id());
--> statement-breakpoint
-- What the delivery function reads, only while it runs, and only this user's application.
GRANT SELECT ("id", "user_id", "job_id", "state") ON "applications" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "applications_in_app_delivery" ON "applications" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND "user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT ("user_id", "application_id", "event", "xmin") ON "application_events" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "application_events_in_app_delivery" ON "application_events" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND "user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "employer_jobs_in_app_delivery" ON "employer_jobs" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on') WITH CHECK (false);
--> statement-breakpoint
CREATE POLICY "employer_form_versions_in_app_delivery" ON "employer_form_versions" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "employer_orgs_in_app_delivery" ON "employer_orgs" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on') WITH CHECK (coalesce(current_setting('app.in_app_delivery', true), '') = 'on');
--> statement-breakpoint
GRANT UPDATE ("is_test", "terms_version", "terms_accepted_at", "terms_accepted_by") ON "employer_orgs" TO autopilot_migrator;
--> statement-breakpoint
-- Any owner of the current organisation, not only the person who created it, may be behind an update a
-- definer makes (terms here, the first domain claim in 0143).
CREATE POLICY "employer_orgs_definer_update" ON "employer_orgs" AS PERMISSIVE FOR UPDATE TO autopilot_migrator
  USING (id = app_current_employer_org()) WITH CHECK (id = app_current_employer_org());
--> statement-breakpoint
CREATE POLICY "employer_domain_claims_in_app_delivery" ON "employer_domain_claims" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on');
--> statement-breakpoint
-- The lapse notice (AC 7): what it reads, and the one topic it may queue.
CREATE POLICY "shared_applications_org_unverified" ON "shared_applications" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.org_unverified', true), '') = 'on' AND "share_state" = 'shared');
--> statement-breakpoint
CREATE POLICY "application_receipts_org_unverified" ON "application_receipts" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.org_unverified', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "applications_org_unverified" ON "applications" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.org_unverified', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "outbox_employer_unverified" ON "outbox" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.org_unverified', true), '') = 'on' AND "topic" = 'notify.employer_unverified');
--> statement-breakpoint
CREATE POLICY "outbox_employer_unverified_insert" ON "outbox" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (coalesce(current_setting('app.org_unverified', true), '') = 'on' AND "topic" = 'notify.employer_unverified' AND "status" = 'pending');
--> statement-breakpoint
-- A withdrawal is the candidate's act, so no employer user is on the row.
CREATE POLICY "employer_audit_events_withdrawn" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND employer_user_id IS NULL AND action = 'application.withdrawn');
--> statement-breakpoint
-- For the candidate's "opened on" dates.
CREATE POLICY "employer_audit_events_copy_reads" ON "employer_audit_events" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.in_app_delivery', true), '') = 'on' AND action = 'application.read');
--> statement-breakpoint
CREATE INDEX "employer_audit_events_copy_idx" ON "employer_audit_events" USING btree ("subject_id", "created_at") WHERE "action" = 'application.read';
--> statement-breakpoint
ALTER TABLE "employer_audit_events" DROP CONSTRAINT "employer_audit_events_actor_ck";
--> statement-breakpoint
ALTER TABLE "employer_audit_events" ADD CONSTRAINT "employer_audit_events_actor_ck" CHECK ("employer_user_id" IS NOT NULL OR "action" LIKE 'verification.%' OR "action" LIKE 'system.%' OR "action" IN ('job.listed', 'job.rechecked', 'job.held', 'job.closed_due', 'job.staff_cleared', 'job.staff_sent_back', 'application.withdrawn'));
--> statement-breakpoint
CREATE POLICY "audit_events_org_test_insert" ON "audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" IS NULL AND "actor" LIKE 'support:%' AND "action" = 'employer_org.test_changed');
--> statement-breakpoint
-- The migrate step's own record. NULL clears it: a run that does not say where it runs is not prod.
CREATE FUNCTION app_set_deploy_env(p_env text) RETURNS void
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_env IS NULL THEN
    DELETE FROM deploy_environment;
    RETURN;
  END IF;
  INSERT INTO deploy_environment (singleton, env) VALUES (true, p_env)
    ON CONFLICT (singleton) DO UPDATE SET env = EXCLUDED.env, set_at = now();
END $$;
--> statement-breakpoint
CREATE FUNCTION app_deploy_env() RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN coalesce((SELECT d.env FROM deploy_environment d), 'unknown');
END $$;
--> statement-breakpoint
CREATE FUNCTION app_set_org_test(p_org uuid, p_is_test boolean, p_staff uuid, p_trace text) RETURNS boolean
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_send_check_ops(p_staff, p_trace);
  PERFORM set_config('app.in_app_delivery', 'on', true);
  UPDATE employer_orgs SET is_test = p_is_test WHERE id = p_org AND is_test IS DISTINCT FROM p_is_test;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (NULL, 'support:' || p_staff::text, 'employer_org.test_changed', 'employer_org',
            p_org::text || '=' || CASE WHEN p_is_test THEN 'test' ELSE 'real' END, 'operator', p_trace);
  RETURN true;
END $$;
--> statement-breakpoint
-- p_digest is the SHA-256 of the plain payload, so a retry that encrypted it again is recognised. Every
-- refusal names its rule in the message (packages/db/src/in-app-delivery.ts reads it).
CREATE FUNCTION app_deliver_in_app(p_application uuid, p_copy uuid, p_form_version uuid, p_name text, p_payload bytea, p_digest text, p_wrapped_key bytea, p_file_keys jsonb, p_shared_fields jsonb, p_draft_version integer, p_validator_version text, p_actor text) RETURNS uuid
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := app_current_user_id();
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_public uuid;
  v_state text;
  v_copy uuid;
  v_digest text;
  v_job record;
  v_org record;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.in_app_delivery', 'on', true);
  SELECT a.job_id, a.state INTO v_public, v_state FROM applications a WHERE a.id = p_application AND a.user_id = v_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'application_not_found' USING ERRCODE = 'no_data_found';
  END IF;
  -- One copy per application, whoever retries (AC 1).
  SELECT r.copy_id, r.payload_digest INTO v_copy, v_digest FROM application_receipts r WHERE r.application_id = p_application AND r.user_id = v_user;
  IF FOUND THEN
    IF v_digest IS DISTINCT FROM p_digest THEN
      RAISE EXCEPTION 'already_delivered' USING ERRCODE = 'unique_violation';
    END IF;
    RETURN v_copy;
  END IF;
  -- AC 3 and condition 10: the row applyTransition wrote in this transaction, not a setting. An event
  -- written inside a savepoint has another transaction id and is refused.
  IF v_state IS DISTINCT FROM 'submitting' OR NOT EXISTS (
       SELECT 1 FROM application_events e WHERE e.application_id = p_application AND e.user_id = v_user
          AND e.event = 'start_submit' AND e.xmin = pg_current_xact_id()::xid) THEN
    RAISE EXCEPTION 'send_not_started' USING ERRCODE = 'check_violation';
  END IF;
  -- Locked until the send commits, so a job that closes or an organisation that lapses waits or wins.
  SELECT j.id, j.org_id, j.title, j.status, j.live_form_version_id, j.closing_at INTO v_job
    FROM employer_jobs j WHERE j.job_id = v_public FOR SHARE;
  IF NOT FOUND OR v_job.status <> 'listed' OR v_job.closing_at <= now() THEN
    RAISE EXCEPTION 'job_not_listed' USING ERRCODE = 'check_violation';
  END IF;
  IF v_job.live_form_version_id IS DISTINCT FROM p_form_version THEN
    RAISE EXCEPTION 'form_changed' USING ERRCODE = 'check_violation';
  END IF;
  SELECT o.name, o.verification_status, o.is_test INTO v_org FROM employer_orgs o WHERE o.id = v_job.org_id FOR SHARE;
  IF NOT FOUND OR v_org.verification_status <> 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'check_violation';
  END IF;
  IF app_deploy_env() <> 'prod' AND NOT v_org.is_test THEN
    RAISE EXCEPTION 'org_not_test_outside_prod' USING ERRCODE = 'check_violation';
  END IF;
  IF app_deploy_env() = 'prod' AND v_org.is_test
     AND NOT EXISTS (SELECT 1 FROM send_pilot_owner p WHERE p.pilot_user_id = v_user) THEN
    RAISE EXCEPTION 'test_org_needs_owner' USING ERRCODE = 'check_violation';
  END IF;
  -- A copy names only its own objects.
  IF jsonb_typeof(p_file_keys) IS DISTINCT FROM 'array' OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_file_keys) k(v)
        WHERE jsonb_typeof(k.v) <> 'string' OR NOT starts_with(k.v #>> '{}', 'shared/' || v_job.org_id::text || '/' || p_copy::text || '/')
           OR (k.v #>> '{}') LIKE '%..%') THEN
    RAISE EXCEPTION 'file_key_not_of_this_copy' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO shared_applications (id, org_id, job_id, form_version_id, candidate_name, received_on, hold_until,
                                   enc_payload, payload_digest, wrapped_key, file_keys)
    VALUES (p_copy, v_job.org_id, v_job.id, p_form_version, p_name, v_today, (v_today + interval '1 year')::date,
            p_payload, p_digest, p_wrapped_key, p_file_keys);
  INSERT INTO application_receipts (user_id, application_id, copy_id, org_name, job_title, payload_digest, shared_fields,
                                    draft_version, validator_version, actor)
    VALUES (v_user, p_application, p_copy, v_org.name, v_job.title, p_digest, p_shared_fields, p_draft_version, p_validator_version, p_actor);
  RETURN p_copy;
END $$;
--> statement-breakpoint
-- True when a copy was open and is now closed. Closing only takes access away, so it needs no more than
-- the candidate's own application.
CREATE FUNCTION app_withdraw_shared(p_application uuid, p_trace text) RETURNS boolean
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid := app_current_user_id();
  v_id uuid;
  v_copy record;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.in_app_delivery', 'on', true);
  UPDATE application_receipts SET withdrawn_at = now()
   WHERE application_id = p_application AND user_id = v_user AND withdrawn_at IS NULL RETURNING copy_id INTO v_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE shared_applications SET share_state = 'withdrawn', withdrawn_at = now()
   WHERE id = v_id AND share_state = 'shared' RETURNING id, org_id INTO v_copy;
  IF FOUND THEN
    INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
      VALUES (v_copy.org_id, 'application.withdrawn', 'shared_application', v_copy.id::text, p_trace);
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
-- Deleting the application or the account deletes the receipt, and the copy closes with it.
CREATE FUNCTION app_receipt_deleted() RETURNS trigger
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_copy record;
BEGIN
  PERFORM set_config('app.in_app_delivery', 'on', true);
  UPDATE shared_applications SET share_state = 'withdrawn', withdrawn_at = now()
   WHERE id = OLD.copy_id AND share_state = 'shared' RETURNING id, org_id INTO v_copy;
  IF FOUND THEN
    INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
      VALUES (v_copy.org_id, 'application.withdrawn', 'shared_application', v_copy.id::text, 'receipt-deleted');
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE FUNCTION candidate_copy_reads(p_application uuid) RETURNS SETOF date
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.in_app_delivery', 'on', true);
  RETURN QUERY
    SELECT DISTINCT (e.created_at AT TIME ZONE 'UTC')::date
      FROM application_receipts r JOIN employer_audit_events e ON e.subject_id = r.copy_id::text AND e.action = 'application.read'
     WHERE r.application_id = p_application AND r.user_id = app_current_user_id()
     ORDER BY 1;
END $$;
--> statement-breakpoint
-- Who would receive this user's application, read fresh for the send check (T-969 D2, conditions 2 and
-- 15). No row when the job is not an in-app one. An organisation that is not verified has no days.
CREATE FUNCTION app_in_app_recipient(p_application uuid) RETURNS TABLE (org_id uuid, employer_job_id uuid, form_version_id uuid, form_hash text, taking_applications boolean, is_test boolean, sender_is_owner boolean, verified_days_ago integer, terms_version integer)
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.in_app_delivery', 'on', true);
  RETURN QUERY
    SELECT o.id, j.id, j.live_form_version_id,
           (SELECT v.content_hash FROM employer_form_versions v WHERE v.id = j.live_form_version_id AND v.job_id = j.id),
           o.verification_status = 'verified' AND j.status = 'listed' AND (j.closing_at IS NULL OR j.closing_at > now()),
           o.is_test, EXISTS (SELECT 1 FROM send_pilot_owner p WHERE p.pilot_user_id = a.user_id),
           CASE WHEN o.verification_status = 'verified' THEN
             (SELECT floor(extract(epoch FROM now() - min(c.verified_at)) / 86400)::integer FROM employer_domain_claims c
               WHERE c.org_id = o.id AND c.status = 'verified') END,
           o.terms_version
      FROM applications a JOIN employer_jobs j ON j.job_id = a.job_id JOIN employer_orgs o ON o.id = j.org_id
     WHERE a.id = p_application AND a.user_id = app_current_user_id();
END $$;
--> statement-breakpoint
-- AC 7: an organisation that stops being verified, for whatever reason, takes no new application (the
-- delivery refuses it) and its candidates are told. One row per candidate and lapse, queued with the
-- status change itself. The payload names no organisation.
CREATE FUNCTION app_employer_org_unverified() RETURNS trigger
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.org_unverified', 'on', true);
  INSERT INTO outbox (user_id, topic, payload, idempotency_key, status)
    SELECT r.user_id, 'notify.employer_unverified',
           jsonb_build_object('userId', r.user_id, 'applicationId', (array_agg(r.application_id ORDER BY r.sent_at DESC, r.id DESC))[1], 'count', count(*)),
           'notify.employer_unverified:' || NEW.id::text || ':' || r.user_id::text || ':' || to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS.US'),
           'pending'
      FROM shared_applications s JOIN application_receipts r ON r.copy_id = s.id JOIN applications a ON a.id = r.application_id
     WHERE s.org_id = NEW.id AND s.share_state = 'shared'
       AND a.state IN ('submitted', 'acknowledged', 'assessment', 'interview_requested', 'interviewing', 'offer')
     GROUP BY r.user_id
    ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- Condition 15: an owner accepts a version of the employer terms; never an older one than before.
CREATE FUNCTION employer_accept_terms(p_version integer, p_trace text) RETURNS boolean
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
BEGIN
  IF v_org IS NULL OR app_current_employer_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE employer_orgs SET terms_version = p_version, terms_accepted_at = now(), terms_accepted_by = app_current_employer_user()
   WHERE id = v_org AND coalesce(terms_version, 0) < p_version;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, app_current_employer_user(), 'org.terms_accepted', 'employer_terms', p_version::text, p_trace);
  RETURN true;
END $$;
--> statement-breakpoint
-- Newest day first; inside a day the order is the random id, so it says nothing about the time. A
-- withdrawn application keeps its line without its content.
CREATE FUNCTION employer_list_applications(p_job uuid, p_before_day date, p_before_id uuid, p_limit integer, p_trace text) RETURNS TABLE (copy_id uuid, candidate_name text, received_on date, share_state text, withdrawn_on date)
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
  v_verified boolean := EXISTS (SELECT 1 FROM employer_orgs o WHERE o.id = app_current_employer_org() AND o.verification_status = 'verified');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, app_current_employer_user(), CASE WHEN v_verified THEN 'application.list' ELSE 'application.list_refused' END,
            'employer_job', p_job::text, p_trace);
  IF NOT v_verified THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, s.candidate_name, s.received_on, CASE WHEN s.share_state = 'shared' THEN 'shared' ELSE 'withdrawn' END,
           (s.withdrawn_at AT TIME ZONE 'UTC')::date
      FROM shared_applications s
     WHERE s.org_id = v_org AND s.job_id = p_job
       AND (p_before_day IS NULL OR (s.received_on, s.id) < (p_before_day, p_before_id))
     ORDER BY s.received_on DESC, s.id DESC LIMIT least(greatest(p_limit, 1), 100);
END $$;
--> statement-breakpoint
-- One open copy of the caller's organisation, as ciphertext with its wrapped key; no row otherwise. The
-- wrapped key goes to the decrypting read path and into no response (condition 8).
CREATE FUNCTION employer_read_application(p_copy uuid, p_trace text) RETURNS TABLE (copy_id uuid, job_id uuid, form_version_id uuid, received_on date, enc_payload bytea, wrapped_key bytea, file_keys jsonb)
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
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_claims = ''
  SET app.mail_gate = ''
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app_current_employer_org();
  v_verified boolean := EXISTS (SELECT 1 FROM employer_orgs o WHERE o.id = app_current_employer_org() AND o.verification_status = 'verified');
  v_open boolean;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_open := v_verified AND EXISTS (SELECT 1 FROM shared_applications s WHERE s.id = p_copy AND s.org_id = v_org AND s.share_state = 'shared');
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, app_current_employer_user(), CASE WHEN v_open THEN 'application.read' ELSE 'application.read_refused' END,
            'shared_application', p_copy::text, p_trace);
  IF NOT v_open THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, s.job_id, s.form_version_id, s.received_on, s.enc_payload, s.wrapped_key, s.file_keys
      FROM shared_applications s WHERE s.id = p_copy AND s.org_id = v_org AND s.share_state = 'shared';
END $$;
--> statement-breakpoint
ALTER FUNCTION app_set_deploy_env(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_set_deploy_env(text) FROM PUBLIC;
--> statement-breakpoint
ALTER FUNCTION app_deploy_env() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_deploy_env() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_deploy_env() TO autopilot_app, autopilot_worker;
--> statement-breakpoint
ALTER FUNCTION app_set_org_test(uuid, boolean, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_set_org_test(uuid, boolean, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_set_org_test(uuid, boolean, uuid, text) TO autopilot_ops;
--> statement-breakpoint
ALTER FUNCTION app_deliver_in_app(uuid, uuid, uuid, text, bytea, text, bytea, jsonb, jsonb, integer, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_deliver_in_app(uuid, uuid, uuid, text, bytea, text, bytea, jsonb, jsonb, integer, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_deliver_in_app(uuid, uuid, uuid, text, bytea, text, bytea, jsonb, jsonb, integer, text, text) TO autopilot_app, autopilot_worker;
--> statement-breakpoint
ALTER FUNCTION app_withdraw_shared(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_withdraw_shared(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_withdraw_shared(uuid, text) TO autopilot_app, autopilot_worker;
--> statement-breakpoint
ALTER FUNCTION app_receipt_deleted() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_receipt_deleted() FROM PUBLIC;
--> statement-breakpoint
ALTER FUNCTION candidate_copy_reads(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION candidate_copy_reads(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION candidate_copy_reads(uuid) TO autopilot_app;
--> statement-breakpoint
ALTER FUNCTION app_in_app_recipient(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_in_app_recipient(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_in_app_recipient(uuid) TO autopilot_app, autopilot_worker;
--> statement-breakpoint
ALTER FUNCTION app_employer_org_unverified() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_employer_org_unverified() FROM PUBLIC;
--> statement-breakpoint
ALTER FUNCTION employer_accept_terms(integer, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_accept_terms(integer, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_accept_terms(integer, text) TO autopilot_employer;
--> statement-breakpoint
ALTER FUNCTION employer_list_applications(uuid, date, uuid, integer, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_list_applications(uuid, date, uuid, integer, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_list_applications(uuid, date, uuid, integer, text) TO autopilot_employer;
--> statement-breakpoint
ALTER FUNCTION employer_read_application(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_read_application(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_read_application(uuid, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_deploy_env() TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_shared_application_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_application_receipt_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "application_receipts_deleted" BEFORE DELETE ON "application_receipts" FOR EACH ROW EXECUTE FUNCTION app_receipt_deleted();
--> statement-breakpoint
CREATE TRIGGER "employer_orgs_unverified" AFTER UPDATE OF "verification_status" ON "employer_orgs" FOR EACH ROW
  WHEN (OLD.verification_status = 'verified' AND NEW.verification_status <> 'verified') EXECUTE FUNCTION app_employer_org_unverified();
--> statement-breakpoint
COMMENT ON COLUMN "deploy_environment"."singleton" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deploy_environment"."env" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "deploy_environment"."set_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."is_test" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."terms_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."terms_accepted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_orgs"."terms_accepted_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."org_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."job_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."form_version_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."share_state" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."candidate_name" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."received_on" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."hold_until" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."withdrawn_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."enc_payload" IS 'class=S2 flags=EN';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."payload_digest" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."wrapped_key" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."file_keys" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "shared_applications"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."application_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."copy_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."org_name" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."job_title" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."sent_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."withdrawn_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."payload_digest" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."shared_fields" IS 'class=S1 flags=UF';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."draft_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."validator_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."actor" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "application_receipts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- The two new gates are pinned on every definer function that exists.
DO $$
DECLARE r record; g text;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    FOREACH g IN ARRAY ARRAY['app.in_app_delivery', 'app.org_unverified'] LOOP
      EXECUTE format('ALTER FUNCTION %s SET %s = ''''', r.fn, g);
    END LOOP;
  END LOOP;
END $$;
