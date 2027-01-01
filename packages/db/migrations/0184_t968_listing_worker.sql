-- T-968 part 4 (docs/design/T-968.md D5, D9 to D12): what the listing worker writes, and nothing else.
-- Expand only: columns, one new gate, functions, and one CHECK that gains values.
--
-- autopilot_listing still holds no write grant on any table (review condition 4 on #779). It writes
-- through these functions only, and each takes the job, revision and form version that were checked:
-- a job that changed since is `stale` and nothing is written.
-- - listing_claim: hands out jobs to check, a job at most once every two minutes unless it changed.
-- - listing_context, listing_places, listing_name_in_use: what the checks need to know about the
--   organisation and the job's own places. No member, no user, no other organisation's row.
-- - listing_pass: writes exactly the public copy (`jobs`, its places, the form) from the stored job,
--   never from arguments, and a company only for the organisation's verified domain.
-- - listing_hold: puts the job in front of staff and takes the public copy down.
-- - listing_close_due: closes jobs whose closing date has passed.
-- employer_close_job now takes the public copy down in the same statement.
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD COLUMN "check_tried_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD COLUMN "hold_findings" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD COLUMN "cleared_codes" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD COLUMN "cleared_revision" integer;
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."check_tried_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."hold_findings" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."cleared_codes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."cleared_revision" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE INDEX "employer_jobs_closing_idx" ON "employer_jobs" USING btree ("closing_at") WHERE "closing_at" IS NOT NULL AND "status" IN ('checking', 'listed');
--> statement-breakpoint
-- The worker and staff have no employer user; every other action still names one.
ALTER TABLE "employer_audit_events" DROP CONSTRAINT "employer_audit_events_actor_ck";
--> statement-breakpoint
ALTER TABLE "employer_audit_events" ADD CONSTRAINT "employer_audit_events_actor_ck" CHECK ("employer_user_id" IS NOT NULL OR "action" LIKE 'verification.%' OR "action" LIKE 'system.%' OR "action" IN ('job.listed', 'job.rechecked', 'job.held', 'job.closed_due', 'job.staff_cleared', 'job.staff_sent_back'));
--> statement-breakpoint
GRANT SELECT ("cleared_codes", "cleared_revision") ON "employer_jobs" TO autopilot_listing;
--> statement-breakpoint
GRANT UPDATE ("job_id", "check_tried_at", "hold_findings") ON "employer_jobs" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_jobs_listing_definer" ON "employer_jobs" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (coalesce(current_setting('app.employer_listing', true), '') = 'on') WITH CHECK (coalesce(current_setting('app.employer_listing', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "employer_form_versions_listing_definer" ON "employer_form_versions" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.employer_listing', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "employer_orgs_listing_definer" ON "employer_orgs" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.employer_listing', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "employer_domain_claims_listing_definer" ON "employer_domain_claims" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.employer_listing', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "employer_audit_events_listing_definer" ON "employer_audit_events" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (coalesce(current_setting('app.employer_listing', true), '') = 'on');
--> statement-breakpoint
CREATE POLICY "employer_audit_events_listing_insert" ON "employer_audit_events" AS PERMISSIVE FOR INSERT TO autopilot_migrator
  WITH CHECK (coalesce(current_setting('app.employer_listing', true), '') = 'on' AND employer_user_id IS NULL);
--> statement-breakpoint
-- The candidate tables the functions touch, column by column.
GRANT SELECT ("id", "source_id", "external_id", "company_id", "title", "location", "remote_type", "comp_min", "comp_max", "pay_min", "pay_max", "comp_currency", "comp_period", "comp_source", "pay_orig_min", "pay_orig_max", "description_text", "posted_at", "first_seen_at", "last_seen_at", "closed_at", "terms_flags", "normalized_title", "description_hash", "content_hash", "version", "enrich_status", "enriched_hash", "dedupe_fingerprint", "form_schema_id", "source_tier", "content_changed_at", "role_id"), INSERT ("source_id", "external_id", "company_id", "title", "location", "remote_type", "comp_min", "comp_max", "pay_min", "pay_max", "comp_currency", "comp_period", "comp_source", "pay_orig_min", "pay_orig_max", "description_text", "posted_at", "first_seen_at", "last_seen_at", "closed_at", "terms_flags", "normalized_title", "description_hash", "content_hash", "version", "enrich_status", "enriched_hash", "dedupe_fingerprint", "form_schema_id", "source_tier", "content_changed_at"), UPDATE ("company_id", "title", "location", "remote_type", "comp_min", "comp_max", "pay_min", "pay_max", "comp_currency", "comp_period", "comp_source", "pay_orig_min", "pay_orig_max", "description_text", "last_seen_at", "closed_at", "normalized_title", "description_hash", "content_hash", "version", "enrich_status", "enriched_hash", "dedupe_fingerprint", "form_schema_id", "source_tier", "content_changed_at") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "domain", "normalized_name", "created_at"), INSERT ("name", "normalized_name", "domain") ON "companies" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "key"), INSERT ("key", "name", "terms_flags") ON "job_sources" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "ats", "signature", "version"), INSERT ("ats", "signature", "schema", "source", "version") ON "form_schemas" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("job_id"), INSERT ("job_id", "raw", "city", "region", "country", "geo_place_id", "lat", "lon", "kind"), DELETE ON "job_locations" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("role_id"), DELETE ON "job_search" TO autopilot_migrator;
--> statement-breakpoint
-- Takes the public copy down at once: the posting closes, and its role leaves search unless another
-- employer still posts it. The role's own state follows in the search reconcile (T-961 D4), which looks
-- at every open role with no search row. Runs only inside the functions below, as their owner.
CREATE FUNCTION app_unlist_employer_job(p_public uuid) RETURNS void
  LANGUAGE sql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
  UPDATE jobs SET closed_at = now() WHERE id = p_public AND closed_at IS NULL;
  DELETE FROM job_search s WHERE s.role_id = (SELECT j.role_id FROM jobs j WHERE j.id = p_public)
    AND NOT EXISTS (SELECT 1 FROM jobs o WHERE o.role_id = s.role_id AND o.source_tier = 'employer_posted' AND o.closed_at IS NULL);
$$;
--> statement-breakpoint
CREATE FUNCTION listing_claim(p_limit integer, p_register integer) RETURNS SETOF uuid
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  RETURN QUERY
    UPDATE employer_jobs SET check_tried_at = now()
     WHERE id IN (
       SELECT j.id FROM employer_jobs j JOIN employer_orgs o ON o.id = j.org_id
        WHERE o.verification_status = 'verified'
          AND (j.status = 'checking' OR (j.status = 'listed' AND coalesce(j.checked_register_version, 0) < p_register))
          AND (j.check_tried_at IS NULL OR j.check_tried_at < now() - interval '2 minutes' OR j.updated_at > j.check_tried_at)
        ORDER BY (j.status = 'checking') DESC, j.check_tried_at NULLS FIRST, j.id
        LIMIT least(greatest(p_limit, 0), 50) FOR UPDATE OF j SKIP LOCKED)
    RETURNING id;
END $$;
--> statement-breakpoint
-- The organisation's name and verified domain, and the questions of the live form that the employer
-- gave a reason for (section 4). No row when the organisation is not verified.
CREATE FUNCTION listing_context(p_job uuid) RETURNS TABLE (org_name text, domain text, reasoned text[])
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  RETURN QUERY
    SELECT o.name, c.domain,
           ARRAY(SELECT split_part(e.subject_id, ':', 2) FROM employer_audit_events e
                  WHERE e.org_id = j.org_id AND e.subject_kind = 'job_question' AND e.action LIKE 'job.flag\_reason.%'
                    AND split_part(e.subject_id, ':', 1) = j.live_form_version_id::text)
      FROM employer_jobs j
      JOIN employer_orgs o ON o.id = j.org_id AND o.verification_status = 'verified'
      JOIN LATERAL (SELECT d.domain FROM employer_domain_claims d
                     WHERE d.org_id = j.org_id AND d.status = 'verified' ORDER BY d.verified_at, d.id LIMIT 1) c ON true
     WHERE j.id = p_job AND j.status IN ('checking', 'listed');
END $$;
--> statement-breakpoint
CREATE FUNCTION listing_places(p_job uuid) RETURNS TABLE (id uuid, region text, country text, lat double precision, lon double precision)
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  RETURN QUERY
    SELECT g.id, g.region, g.country, g.lat, g.lon
      FROM employer_jobs j JOIN geo_places g ON g.id = ANY (j.place_ids)
     WHERE j.id = p_job AND j.status IN ('checking', 'listed');
END $$;
--> statement-breakpoint
-- True when no company has the organisation's domain yet and another company already has its name:
-- postings are grouped by company name, so an impostor could join and lead a real company's roles.
CREATE FUNCTION listing_name_in_use(p_job uuid, p_normalized text) RETURNS boolean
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
DECLARE
  v_domain text;
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  SELECT d.domain INTO v_domain FROM employer_jobs j JOIN employer_domain_claims d ON d.org_id = j.org_id AND d.status = 'verified'
   WHERE j.id = p_job ORDER BY d.verified_at, d.id LIMIT 1;
  RETURN NOT EXISTS (SELECT 1 FROM companies c WHERE c.domain = v_domain)
     AND EXISTS (SELECT 1 FROM companies c WHERE c.normalized_name = p_normalized);
END $$;
--> statement-breakpoint
-- A job's places as the public copy shows them: its own places in the order the employer gave, or for
-- remote work with no place, the countries it is open to (none means anywhere).
CREATE FUNCTION app_employer_job_places(p_places uuid[], p_policy text, p_countries text[])
  RETURNS TABLE (n bigint, raw text, city text, region text, country text, geo_place_id uuid, lat double precision, lon double precision)
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT p.n, concat_ws(', ', g.name, CASE WHEN g.region ~ '^[A-Z]{2}-[A-Z]' THEN split_part(g.region, '-', 2) END,
                        CASE WHEN g.country <> 'US' THEN g.country END),
         g.name, g.region, g.country, g.id, g.lat, g.lon
    FROM unnest(p_places) WITH ORDINALITY AS p(id, n) JOIN geo_places g ON g.id = p.id
  UNION ALL
  SELECT 1000 + c.n, 'Remote, ' || c.code, NULL, NULL, c.code, NULL, NULL, NULL
    FROM unnest(p_countries) WITH ORDINALITY AS c(code, n) WHERE p_policy = 'remote'
  UNION ALL
  SELECT 2000, 'Remote', NULL, NULL, NULL, NULL, NULL, NULL
   WHERE p_policy = 'remote' AND cardinality(p_places) = 0 AND cardinality(p_countries) = 0;
$$;
--> statement-breakpoint
-- Returns `listed`, `stale` (the job or form changed since it was checked, or left `checking`),
-- `not_verified` or `closing_date_past`.
CREATE FUNCTION listing_pass(p_job uuid, p_revision integer, p_version uuid, p_register integer, p_normalized_title text, p_normalized_company text, p_trace text) RETURNS text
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
DECLARE
  v_job employer_jobs%ROWTYPE;
  v_form employer_form_versions%ROWTYPE;
  v_name text;
  v_domain text;
  v_company uuid;
  v_source uuid;
  v_form_id uuid;
  v_public uuid;
  v_terms jsonb;
  v_location text;
  v_text_hash text;
  v_hash text;
  v_old_hash text;
  v_was_closed boolean;
  v_changed boolean;
  v_min bigint;
  v_max bigint;
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job FOR UPDATE;
  IF NOT FOUND OR v_job.status NOT IN ('checking', 'listed') OR v_job.revision <> p_revision
     OR v_job.live_form_version_id IS DISTINCT FROM p_version THEN
    RETURN 'stale';
  END IF;
  SELECT o.name INTO v_name FROM employer_orgs o WHERE o.id = v_job.org_id AND o.verification_status = 'verified';
  SELECT d.domain INTO v_domain FROM employer_domain_claims d
   WHERE d.org_id = v_job.org_id AND d.status = 'verified' ORDER BY d.verified_at, d.id LIMIT 1;
  IF v_name IS NULL OR v_domain IS NULL THEN
    RETURN 'not_verified';
  END IF;
  IF v_job.closing_at <= now() THEN
    RETURN 'closing_date_past';
  END IF;
  SELECT * INTO STRICT v_form FROM employer_form_versions v WHERE v.id = p_version;

  -- Two first listings of one domain must not make two companies.
  PERFORM pg_advisory_xact_lock(hashtextextended('listing_company:' || v_domain, 0));
  SELECT c.id INTO v_company FROM companies c WHERE c.domain = v_domain ORDER BY c.created_at, c.id LIMIT 1;
  IF v_company IS NULL THEN
    INSERT INTO companies (name, normalized_name, domain) VALUES (v_name, p_normalized_company, v_domain) RETURNING id INTO v_company;
  END IF;
  -- Out of the automatic lanes until in-app delivery lands (T-969).
  v_terms := jsonb_build_object('v', 1, 'source', 'autopilot', 'access', 'licensed', 'automatedApply', 'manual_only',
                                'attributionRequired', false, 'rawRetentionDays', 0, 'reviewedAt', '2026-12-31');
  INSERT INTO job_sources (key, name, terms_flags) VALUES ('autopilot', 'Autopilot', v_terms) ON CONFLICT (key) DO NOTHING;
  SELECT s.id INTO STRICT v_source FROM job_sources s WHERE s.key = 'autopilot';
  INSERT INTO form_schemas (ats, signature, schema, source, version)
    VALUES ('autopilot', v_form.content_hash, v_form.schema, 'native', 1) ON CONFLICT (ats, signature, version) DO NOTHING;
  SELECT f.id INTO STRICT v_form_id FROM form_schemas f
   WHERE f.ats = 'autopilot' AND f.signature = v_form.content_hash AND f.version = 1;

  SELECT string_agg(l.raw, '; ' ORDER BY l.n) INTO v_location FROM app_employer_job_places(v_job.place_ids, v_job.remote_policy, v_job.remote_countries) l;
  v_text_hash := encode(sha256(convert_to(v_job.description, 'UTF8')), 'hex');
  v_hash := encode(sha256(convert_to(jsonb_build_array(v_job.title, v_text_hash, v_location, v_job.remote_policy,
    v_job.pay_min_annual, v_job.pay_max_annual, v_job.pay_currency, v_job.pay_period)::text, 'UTF8')), 'hex');
  v_min := round(v_job.pay_min_annual)::bigint;
  v_max := round(v_job.pay_max_annual)::bigint;
  SELECT j.content_hash, j.closed_at IS NOT NULL INTO v_old_hash, v_was_closed
    FROM jobs j WHERE j.source_id = v_source AND j.external_id = p_job::text;
  v_changed := v_old_hash IS DISTINCT FROM v_hash OR v_was_closed;
  INSERT INTO jobs (source_id, external_id, company_id, title, location, remote_type, comp_min, comp_max, pay_min, pay_max,
                    comp_currency, comp_period, comp_source, pay_orig_min, pay_orig_max, description_text, posted_at, first_seen_at, last_seen_at,
                    terms_flags, normalized_title, description_hash, content_hash, version, enrich_status, form_schema_id,
                    source_tier, content_changed_at)
    VALUES (v_source, p_job::text, v_company, v_job.title, v_location, v_job.remote_policy,
            CASE WHEN v_max <= 2147483647 THEN v_min END, CASE WHEN v_max <= 2147483647 THEN v_max END, v_min, v_max,
            v_job.pay_currency, v_job.pay_period, 'employer',
            -- T-830: the figures as the employer wrote them, when they are not yearly.
            CASE WHEN v_job.pay_period <> 'year' THEN v_job.pay_min END, CASE WHEN v_job.pay_period <> 'year' THEN v_job.pay_max END,
            v_job.description, now(), now(), now(),
            v_terms, p_normalized_title, v_text_hash, v_hash, 1, 'pending', v_form_id, 'employer_posted', now())
    ON CONFLICT (source_id, external_id) DO UPDATE SET
      company_id = EXCLUDED.company_id, title = EXCLUDED.title, location = EXCLUDED.location, remote_type = EXCLUDED.remote_type,
      comp_min = EXCLUDED.comp_min, comp_max = EXCLUDED.comp_max, pay_min = EXCLUDED.pay_min, pay_max = EXCLUDED.pay_max,
      comp_currency = EXCLUDED.comp_currency, comp_period = EXCLUDED.comp_period, comp_source = EXCLUDED.comp_source,
      pay_orig_min = EXCLUDED.pay_orig_min, pay_orig_max = EXCLUDED.pay_orig_max, description_text = EXCLUDED.description_text, last_seen_at = now(), closed_at = NULL,
      normalized_title = EXCLUDED.normalized_title, description_hash = EXCLUDED.description_hash,
      content_hash = EXCLUDED.content_hash, form_schema_id = EXCLUDED.form_schema_id, source_tier = EXCLUDED.source_tier,
      version = CASE WHEN v_changed THEN jobs.version + 1 ELSE jobs.version END,
      -- Changed or open again: the rules, the role and the vector are worked out again from here.
      enrich_status = CASE WHEN v_changed THEN 'pending' ELSE jobs.enrich_status END,
      enriched_hash = CASE WHEN v_changed THEN NULL ELSE jobs.enriched_hash END,
      dedupe_fingerprint = CASE WHEN v_changed THEN NULL ELSE jobs.dedupe_fingerprint END,
      content_changed_at = CASE WHEN v_changed THEN now() ELSE jobs.content_changed_at END
    RETURNING id INTO v_public;
  IF v_changed THEN
    DELETE FROM job_locations WHERE job_id = v_public;
    INSERT INTO job_locations (job_id, raw, city, region, country, geo_place_id, lat, lon, kind)
      SELECT v_public, l.raw, l.city, l.region, l.country, l.geo_place_id, l.lat, l.lon, v_job.remote_policy
        FROM app_employer_job_places(v_job.place_ids, v_job.remote_policy, v_job.remote_countries) l ORDER BY l.n;
  END IF;
  UPDATE employer_jobs SET status = 'listed', job_id = v_public, checked_register_version = p_register, checked_at = now(),
         hold_findings = '[]'
   WHERE id = p_job;
  INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_job.org_id, CASE v_job.status WHEN 'listed' THEN 'job.rechecked' ELSE 'job.listed' END, 'employer_job', p_job::text, p_trace);
  RETURN 'listed';
END $$;
--> statement-breakpoint
-- Puts a checked job in front of staff (section 5) and takes the public copy down. Codes and places
-- of the matches only, never the employer's words. Returns `held` or `stale`.
CREATE FUNCTION listing_hold(p_job uuid, p_revision integer, p_version uuid, p_codes text[], p_findings jsonb, p_trace text) RETURNS text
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
DECLARE
  v_job employer_jobs%ROWTYPE;
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job FOR UPDATE;
  IF NOT FOUND OR v_job.status NOT IN ('checking', 'listed') OR v_job.revision <> p_revision
     OR v_job.live_form_version_id IS DISTINCT FROM p_version THEN
    RETURN 'stale';
  END IF;
  UPDATE employer_jobs SET status = 'held', hold_codes = p_codes, hold_findings = p_findings,
         checked_register_version = NULL, checked_at = NULL
   WHERE id = p_job;
  PERFORM app_unlist_employer_job(v_job.job_id);
  INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_job.org_id, 'job.held', 'employer_job', p_job::text, p_trace);
  RETURN 'held';
END $$;
--> statement-breakpoint
-- D12: returns how many jobs it closed. Reopening one needs a new closing date and runs every check.
CREATE FUNCTION listing_close_due(p_limit integer, p_trace text) RETURNS integer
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_listing = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
#variable_conflict use_column
DECLARE
  v_job employer_jobs%ROWTYPE;
  v_count integer := 0;
BEGIN
  PERFORM set_config('app.employer_listing', 'on', true);
  FOR v_job IN
    SELECT * FROM employer_jobs j WHERE j.status IN ('checking', 'listed') AND j.closing_at <= now()
     ORDER BY j.closing_at, j.id LIMIT least(greatest(p_limit, 0), 500) FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE employer_jobs SET status = 'closed', closed_at = now(), checked_register_version = NULL, checked_at = NULL
     WHERE id = v_job.id;
    PERFORM app_unlist_employer_job(v_job.job_id);
    INSERT INTO employer_audit_events (org_id, action, subject_kind, subject_id, trace_id)
      VALUES (v_job.org_id, 'job.closed_due', 'employer_job', v_job.id::text, p_trace);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;
--> statement-breakpoint
-- As before, and the public copy comes down in the same transaction (D12).
CREATE OR REPLACE FUNCTION employer_close_job(p_job uuid, p_trace text) RETURNS text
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_job employer_jobs%ROWTYPE;
BEGIN
  IF v_org IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job AND j.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_job.status = 'closed' THEN
    RETURN 'already_closed';
  END IF;
  IF v_job.status = 'draft' THEN
    RETURN 'not_published';
  END IF;
  UPDATE employer_jobs j
     SET status = 'closed', closed_at = now(), closed_hold_codes = j.hold_codes, hold_codes = '{}',
         checked_register_version = NULL, checked_at = NULL
   WHERE j.id = p_job;
  PERFORM app_unlist_employer_job(v_job.job_id);
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'job.close', 'employer_job', p_job::text, p_trace);
  RETURN 'closed';
END $$;
--> statement-breakpoint
ALTER FUNCTION listing_claim(integer, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION listing_context(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION listing_places(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION listing_name_in_use(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION listing_pass(uuid, integer, uuid, integer, text, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION listing_hold(uuid, integer, uuid, text[], jsonb, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION listing_close_due(integer, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_unlist_employer_job(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_employer_job_places(uuid[], text, text[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_claim(integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_context(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_places(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_name_in_use(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_pass(uuid, integer, uuid, integer, text, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_hold(uuid, integer, uuid, text[], jsonb, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION listing_close_due(integer, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_unlist_employer_job(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_employer_job_places(uuid[], text, text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_claim(integer, integer) TO autopilot_listing;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_context(uuid) TO autopilot_listing;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_places(uuid) TO autopilot_listing;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_name_in_use(uuid, text) TO autopilot_listing;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_pass(uuid, integer, uuid, integer, text, text, text) TO autopilot_listing;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_hold(uuid, integer, uuid, text[], jsonb, text) TO autopilot_listing;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION listing_close_due(integer, text) TO autopilot_listing;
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
    EXECUTE format('ALTER FUNCTION %s SET app.employer_listing = ''''', r.fn);
  END LOOP;
END $$;
