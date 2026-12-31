-- T-967 part 1: employers claim or link the jobs we crawled (docs/design/T-967.md, expand only).
--   * employer_permissions (the exact consent text, person, time), employer_claimed_jobs (one active claim per
--     job) and employer_link_requests (a pasted link, read later by the worker). Employer side, RLS on org.
--   * Every write goes through a definer. The employer role has no grant on jobs, companies or company_boards.
--   * A claim writes jobs.source_tier = 'employer_claimed' and touches content_changed_at; the role and its
--     search row follow through the reconcile sweep (T-961 D4), not in this transaction.
--   * The kind check (T-835 requireOrgKind) is added when employer_orgs gets a kind column.
CREATE TABLE "employer_permissions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"granted_by" uuid NOT NULL,
	"text_version" text NOT NULL,
	"consent_text" text NOT NULL,
	"shows_description" boolean DEFAULT false NOT NULL,
	"previous_interval_s" integer,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employer_claimed_jobs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"release_reason" text,
	"delivery_choice" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_claimed_jobs_choice_ck" CHECK ("delivery_choice" IS NULL OR "delivery_choice" IN ('in_app', 'email', 'hiring_system')),
	CONSTRAINT "employer_claimed_jobs_reason_ck" CHECK ("release_reason" IS NULL OR "release_reason" ~ '^[a-z_]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE "employer_link_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"url" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"code" text,
	"board_id" uuid,
	"job_count" integer,
	"terminal_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_link_requests_status_ck" CHECK ("status" IN ('pending', 'reading', 'listing', 'listed', 'refused', 'failed')),
	CONSTRAINT "employer_link_requests_url_ck" CHECK (length("url") <= 2048)
);
--> statement-breakpoint
ALTER TABLE "employer_permissions" ADD CONSTRAINT "employer_permissions_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_permissions" ADD CONSTRAINT "employer_permissions_granted_by_employer_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_claimed_jobs" ADD CONSTRAINT "employer_claimed_jobs_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_claimed_jobs" ADD CONSTRAINT "employer_claimed_jobs_permission_id_employer_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."employer_permissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_link_requests" ADD CONSTRAINT "employer_link_requests_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employer_link_requests" ADD CONSTRAINT "employer_link_requests_created_by_employer_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employer_permissions_active_key" ON "employer_permissions" USING btree ("org_id","company_id") WHERE withdrawn_at IS NULL;--> statement-breakpoint
CREATE INDEX "employer_permissions_org_idx" ON "employer_permissions" USING btree ("org_id","granted_at");--> statement-breakpoint
CREATE INDEX "employer_permissions_granted_by_idx" ON "employer_permissions" USING btree ("granted_by");--> statement-breakpoint
CREATE UNIQUE INDEX "employer_claimed_jobs_active_key" ON "employer_claimed_jobs" USING btree ("job_id") WHERE released_at IS NULL;--> statement-breakpoint
CREATE INDEX "employer_claimed_jobs_org_idx" ON "employer_claimed_jobs" USING btree ("org_id","claimed_at");--> statement-breakpoint
CREATE INDEX "employer_claimed_jobs_permission_idx" ON "employer_claimed_jobs" USING btree ("permission_id");--> statement-breakpoint
CREATE INDEX "employer_link_requests_org_idx" ON "employer_link_requests" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "employer_link_requests_created_by_idx" ON "employer_link_requests" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "employer_link_requests_open_idx" ON "employer_link_requests" USING btree ("created_at") WHERE status IN ('pending', 'reading', 'listing');--> statement-breakpoint
CREATE TRIGGER "employer_permissions_set_updated_at" BEFORE UPDATE ON "employer_permissions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "employer_claimed_jobs_set_updated_at" BEFORE UPDATE ON "employer_claimed_jobs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "employer_link_requests_set_updated_at" BEFORE UPDATE ON "employer_link_requests" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
-- Employer side: RLS in the same migration. The employer role reads its own organisation's rows and writes none.
ALTER TABLE "employer_permissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employer_permissions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employer_claimed_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employer_claimed_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employer_link_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employer_link_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON "employer_permissions", "employer_claimed_jobs", "employer_link_requests" TO autopilot_employer;--> statement-breakpoint
CREATE POLICY "employer_permissions_employer" ON "employer_permissions" AS PERMISSIVE FOR SELECT TO autopilot_employer USING (org_id = app_current_employer_org());--> statement-breakpoint
CREATE POLICY "employer_claimed_jobs_employer" ON "employer_claimed_jobs" AS PERMISSIVE FOR SELECT TO autopilot_employer USING (org_id = app_current_employer_org());--> statement-breakpoint
CREATE POLICY "employer_link_requests_employer" ON "employer_link_requests" AS PERMISSIVE FOR SELECT TO autopilot_employer USING (org_id = app_current_employer_org());--> statement-breakpoint
-- The definers' owner. Each definer filters by its own organisation explicitly; app_job_delivery_state and
-- the sweep have no organisation in the session, so these policies are open to the owner only.
GRANT SELECT, INSERT, UPDATE ON "employer_permissions", "employer_claimed_jobs", "employer_link_requests" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "employer_permissions_definer" ON "employer_permissions" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "employer_claimed_jobs_definer" ON "employer_claimed_jobs" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "employer_link_requests_definer" ON "employer_link_requests" AS PERMISSIVE FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true);--> statement-breakpoint
-- What the definers read of other tables.
GRANT SELECT ("id", "board_id", "company_id", "duplicate_of", "closed_at", "title", "source_tier") ON "jobs" TO autopilot_migrator;--> statement-breakpoint
GRANT UPDATE ("source_tier", "content_changed_at") ON "jobs" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "domain", "name") ON "companies" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "confirmed_via", "confirm_blocked_at", "confirm_checked_at", "retired_at", "refresh_interval_s", "due_at") ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
GRANT UPDATE ("refresh_interval_s", "due_at") ON "company_boards" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("org_id", "domain", "status") ON "employer_domain_claims" TO autopilot_migrator;--> statement-breakpoint
-- Three columns only; app_claim_check pins the employer settings, so it filters by its own argument.
CREATE POLICY "employer_domain_claims_claims" ON "employer_domain_claims" AS PERMISSIVE FOR SELECT TO autopilot_migrator USING (true);--> statement-breakpoint
CREATE POLICY "employer_orgs_claim_sweep" ON "employer_orgs" AS PERMISSIVE FOR SELECT TO autopilot_migrator USING (nullif(current_setting('app.system_scope', true), '') = 'employer_claim_sweep');--> statement-breakpoint
-- D1: may this organisation claim this job? Reads stored evidence only; fetches nothing (W3 on #963).
CREATE FUNCTION app_claim_check(p_org uuid, p_job uuid) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM jobs j
      JOIN company_boards b ON b.id = j.board_id
      JOIN companies c ON c.id = j.company_id
      JOIN employer_domain_claims d ON d.org_id = p_org AND d.status = 'verified'
       AND (lower(c.domain) = d.domain OR lower(c.domain) LIKE '%.' || d.domain)
     WHERE j.id = p_job AND j.duplicate_of IS NULL AND j.closed_at IS NULL
       AND b.confirmed_via IS NOT NULL AND b.confirm_blocked_at IS NULL AND b.retired_at IS NULL
       AND b.confirm_checked_at IS NOT NULL AND b.confirm_checked_at > now() - interval '8 days');
$$;
--> statement-breakpoint
CREATE FUNCTION employer_grant_permission(p_company uuid, p_text_version text, p_text text, p_shows_description boolean, p_trace text) RETURNS uuid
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
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_id uuid;
BEGIN
  IF v_org IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role <> 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(coalesce(p_text, '')) NOT BETWEEN 20 AND 4000 OR p_text_version !~ '^[a-z0-9._-]{1,40}$' THEN
    RAISE EXCEPTION 'invalid consent text' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The company must be one of this organisation's verified domains' companies, with a confirmed board.
  IF NOT EXISTS (
    SELECT 1 FROM companies c
      JOIN employer_domain_claims d ON d.org_id = v_org AND d.status = 'verified'
       AND (lower(c.domain) = d.domain OR lower(c.domain) LIKE '%.' || d.domain)
     WHERE c.id = p_company) THEN
    RAISE EXCEPTION 'not_your_domain' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO employer_permissions (org_id, company_id, granted_by, text_version, consent_text, shows_description)
    VALUES (v_org, p_company, v_user, p_text_version, p_text, coalesce(p_shows_description, false))
    ON CONFLICT (org_id, company_id) WHERE withdrawn_at IS NULL DO NOTHING
    RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'permission_exists' USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'employer_permission.grant', 'employer_permission', v_id::text, p_trace);
  RETURN v_id;
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_claimable_jobs(p_permission uuid, p_limit integer, p_trace text) RETURNS TABLE (job_id uuid, title text)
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
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_company uuid;
BEGIN
  IF v_org IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT p.company_id INTO v_company FROM employer_permissions p
   WHERE p.id = p_permission AND p.org_id = v_org AND p.withdrawn_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'permission not found' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN QUERY
    SELECT j.id, j.title FROM jobs j
     WHERE j.company_id = v_company AND app_claim_check(v_org, j.id)
       AND NOT EXISTS (SELECT 1 FROM employer_claimed_jobs c WHERE c.job_id = j.id AND c.released_at IS NULL)
     ORDER BY j.title, j.id LIMIT least(greatest(coalesce(p_limit, 100), 1), 500);
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_claim_jobs(p_permission uuid, p_jobs uuid[], p_trace text) RETURNS integer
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
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_company uuid;
  v_job uuid;
  v_board uuid;
  v_claimed integer := 0;
  v_n integer;
BEGIN
  IF v_org IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(p_jobs) > 200 THEN
    RAISE EXCEPTION 'too many jobs' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  SELECT p.company_id INTO v_company FROM employer_permissions p
   WHERE p.id = p_permission AND p.org_id = v_org AND p.withdrawn_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'permission not found' USING ERRCODE = 'no_data_found';
  END IF;
  FOR v_job IN SELECT DISTINCT x FROM unnest(p_jobs) x ORDER BY x LOOP
    -- A job must belong to the permission's company and pass D1; a refused job is skipped, not guessed at.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = v_job AND j.company_id = v_company)
               OR NOT app_claim_check(v_org, v_job);
    INSERT INTO employer_claimed_jobs (org_id, job_id, permission_id) VALUES (v_org, v_job, p_permission)
      ON CONFLICT (job_id) WHERE released_at IS NULL DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    CONTINUE WHEN v_n = 0;
    UPDATE jobs SET source_tier = 'employer_claimed', content_changed_at = now() WHERE id = v_job;
    SELECT board_id INTO v_board FROM jobs WHERE id = v_job;
    v_claimed := v_claimed + 1;
    INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
      VALUES (v_org, v_user, 'employer_job.claim', 'job', v_job::text, p_trace);
  END LOOP;
  -- D8: claimed boards refresh at the floor of the cadence (3600 s, the T-714 range check), not slower; the old value is kept on the permission.
  IF v_claimed > 0 THEN
    UPDATE employer_permissions SET previous_interval_s = coalesce(previous_interval_s, (SELECT b.refresh_interval_s FROM company_boards b WHERE b.id = v_board))
     WHERE id = p_permission;
    UPDATE company_boards SET refresh_interval_s = 3600, due_at = least(coalesce(due_at, now()), now())
     WHERE id = v_board AND refresh_interval_s > 3600;
  END IF;
  RETURN v_claimed;
END $$;
--> statement-breakpoint
-- D9 and the sweep's release: one place that undoes a claim.
CREATE FUNCTION app_release_claims(p_permission uuid, p_reason text) RETURNS integer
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  WITH rel AS (
    UPDATE employer_claimed_jobs SET released_at = now(), release_reason = p_reason
     WHERE permission_id = p_permission AND released_at IS NULL RETURNING job_id)
  UPDATE jobs SET source_tier = NULL, content_changed_at = now()
   WHERE id IN (SELECT job_id FROM rel) AND source_tier = 'employer_claimed';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_withdraw_permission(p_permission uuid, p_trace text) RETURNS integer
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
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_prev integer;
  v_n integer;
BEGIN
  IF v_org IS NULL OR v_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'an owner of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT p.previous_interval_s INTO v_prev FROM employer_permissions p
   WHERE p.id = p_permission AND p.org_id = v_org AND p.withdrawn_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_n := app_release_claims(p_permission, 'withdrawn');
  UPDATE employer_permissions SET withdrawn_at = now(), withdrawn_by = v_user WHERE id = p_permission;
  IF v_prev IS NOT NULL THEN
    UPDATE company_boards SET refresh_interval_s = v_prev
     WHERE id IN (SELECT j.board_id FROM jobs j JOIN employer_claimed_jobs c ON c.job_id = j.id WHERE c.permission_id = p_permission)
       AND refresh_interval_s = 3600;
  END IF;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'employer_permission.withdraw', 'employer_permission', p_permission::text, p_trace);
  RETURN v_n;
END $$;
--> statement-breakpoint
CREATE FUNCTION employer_set_delivery_choice(p_choice text, p_trace text) RETURNS integer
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
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_n integer;
BEGIN
  IF v_org IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_choice NOT IN ('in_app', 'email', 'hiring_system') THEN
    RAISE EXCEPTION 'invalid delivery choice' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE employer_claimed_jobs SET delivery_choice = p_choice WHERE org_id = v_org AND released_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'employer_delivery.choose', 'employer_org', v_org::text, p_trace);
  RETURN v_n;
END $$;
--> statement-breakpoint
-- D10: what the send path asks. `none` (no claim), `unanswered` (a claim, no choice) or the choice. The answer
-- never widens a lane: callers treat `unanswered` and `none` the same (W2 on #963).
CREATE FUNCTION app_job_delivery_state(p_job uuid) RETURNS text
  LANGUAGE sql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
  SELECT coalesce((SELECT coalesce(c.delivery_choice, 'unanswered') FROM employer_claimed_jobs c
                    WHERE c.job_id = p_job AND c.released_at IS NULL), 'none');
$$;
--> statement-breakpoint
-- The sweep (D, "what ends a claim"): each reason has its own code.
CREATE FUNCTION app_employer_claim_sweep() RETURNS jsonb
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
  SET app.user_id = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_p record;
  v_reason text;
  v_counts jsonb := '{}'::jsonb;
  v_n integer;
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'employer_claim_sweep' THEN
    RAISE EXCEPTION 'employer_claim_sweep scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whole permissions end when the organisation is no longer verified or the domain claim lapsed.
  FOR v_p IN SELECT p.id, p.org_id, p.company_id FROM employer_permissions p
              WHERE p.withdrawn_at IS NULL ORDER BY p.id FOR UPDATE LOOP
    v_reason := CASE
      WHEN (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_p.org_id) IS DISTINCT FROM 'verified' THEN 'org_unverified'
      WHEN NOT EXISTS (SELECT 1 FROM companies c JOIN employer_domain_claims d ON d.org_id = v_p.org_id AND d.status = 'verified'
                        AND (lower(c.domain) = d.domain OR lower(c.domain) LIKE '%.' || d.domain) WHERE c.id = v_p.company_id) THEN 'domain_lapsed'
      ELSE NULL END;
    IF v_reason IS NOT NULL THEN
      v_n := app_release_claims(v_p.id, v_reason);
      UPDATE employer_permissions SET withdrawn_at = now() WHERE id = v_p.id;
      v_counts := jsonb_set(v_counts, ARRAY[v_reason], to_jsonb(coalesce((v_counts ->> v_reason)::integer, 0) + v_n));
    END IF;
  END LOOP;
  -- Single claims end when their own evidence goes stale.
  FOR v_p IN SELECT c.id, c.permission_id, c.job_id,
               CASE
                 WHEN j.duplicate_of IS NOT NULL THEN 'job_duplicate'
                 WHEN j.closed_at IS NOT NULL THEN 'job_closed'
                 WHEN b.confirmed_via IS NULL OR b.confirm_blocked_at IS NOT NULL OR b.retired_at IS NOT NULL THEN 'board_unconfirmed'
                 WHEN b.confirm_checked_at IS NULL OR b.confirm_checked_at <= now() - interval '8 days' THEN 'board_unchecked'
                 ELSE NULL END AS reason
             FROM employer_claimed_jobs c JOIN jobs j ON j.id = c.job_id LEFT JOIN company_boards b ON b.id = j.board_id
            WHERE c.released_at IS NULL ORDER BY c.id FOR UPDATE OF c LOOP
    CONTINUE WHEN v_p.reason IS NULL;
    UPDATE employer_claimed_jobs SET released_at = now(), release_reason = v_p.reason WHERE id = v_p.id;
    UPDATE jobs SET source_tier = NULL, content_changed_at = now() WHERE id = v_p.job_id AND source_tier = 'employer_claimed';
    v_counts := jsonb_set(v_counts, ARRAY[v_p.reason], to_jsonb(coalesce((v_counts ->> v_p.reason)::integer, 0) + 1));
  END LOOP;
  RETURN v_counts;
END $$;
--> statement-breakpoint
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app_claim_check(uuid, uuid)', 'app_release_claims(uuid, text)', 'app_job_delivery_state(uuid)', 'app_employer_claim_sweep()',
    'employer_grant_permission(uuid, text, text, boolean, text)', 'employer_claimable_jobs(uuid, integer, text)',
    'employer_claim_jobs(uuid, uuid[], text)', 'employer_withdraw_permission(uuid, text)', 'employer_set_delivery_choice(text, text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO autopilot_migrator', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_grant_permission(uuid, text, text, boolean, text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_claimable_jobs(uuid, integer, text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_claim_jobs(uuid, uuid[], text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_withdraw_permission(uuid, text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_set_delivery_choice(text, text) TO autopilot_employer;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_job_delivery_state(uuid) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_employer_claim_sweep() TO autopilot_worker;

--> statement-breakpoint
CREATE POLICY "employer_link_requests_retention_select" ON "employer_link_requests" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("employer_link_requests"."terminal_at" < now() - interval '90 days'));--> statement-breakpoint
CREATE POLICY "employer_link_requests_retention_delete" ON "employer_link_requests" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("employer_link_requests"."terminal_at" < now() - interval '90 days'));
--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."granted_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."text_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."consent_text" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."shows_description" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."previous_interval_s" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."granted_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."withdrawn_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."withdrawn_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_permissions"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."permission_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."claimed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."released_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."release_reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."delivery_choice" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_claimed_jobs"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."org_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."created_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."url" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."code" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."board_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."job_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."terminal_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "employer_link_requests"."updated_at" IS 'class=S1 flags=';
