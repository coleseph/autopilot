-- T-827 (F-54): the text of a job closed for 30 days goes, unless somebody still uses the job
-- (packages/db/src/job-archive.ts). An archived job is a closed one without a content hash, so
-- there is no new column. Expand only: an older worker neither archives nor minds an archived row.
CREATE INDEX "jobs_archive_due_idx" ON "jobs" USING btree ("closed_at", "id")
  WHERE closed_at IS NOT NULL AND content_hash IS NOT NULL;
--> statement-breakpoint
-- A posting that could not be read is forgotten 90 days after it was last listed (retention purge).
CREATE POLICY "posting_quarantine_retention_select" ON "posting_quarantine" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("posting_quarantine"."last_seen_at" < now() - interval '90 days'));
--> statement-breakpoint
CREATE POLICY "posting_quarantine_retention_delete" ON "posting_quarantine" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("posting_quarantine"."last_seen_at" < now() - interval '90 days'));
--> statement-breakpoint
-- Who still uses a job is in users' own rows, which the archive job may not see. A row that it
-- could not see would mean a wrong delete, so it asks one SECURITY DEFINER function, which answers
-- with job ids and nothing else. Users' rows are read behind a new gate, app.job_archive, that only
-- this function opens and every other definer function pins.
GRANT SELECT ("job_id") ON "applications" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("job_id", "saved_at", "status") ON "matches" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("job_id") ON "contacts" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("resolved_job_id") ON "saved_links" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("job_id", "flagged_at", "auto_flagged_at", "auto_cleared_at") ON "posting_report_flags" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "applications_job_archive_gate" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.job_archive', true) = 'on');
--> statement-breakpoint
CREATE POLICY "matches_job_archive_gate" ON "matches" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.job_archive', true) = 'on');
--> statement-breakpoint
CREATE POLICY "contacts_job_archive_gate" ON "contacts" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.job_archive', true) = 'on');
--> statement-breakpoint
CREATE POLICY "saved_links_job_archive_gate" ON "saved_links" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.job_archive', true) = 'on');
--> statement-breakpoint
CREATE FUNCTION app_jobs_in_use(p_jobs uuid[]) RETURNS SETOF uuid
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
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'job_closure' THEN
    RAISE EXCEPTION 'jobs in use needs system scope job_closure and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_jobs IS NULL OR cardinality(p_jobs) > 1000 THEN
    RAISE EXCEPTION 'between 0 and 1000 jobs' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.job_archive', 'on', true);
  RETURN QUERY
    SELECT x.id FROM unnest(p_jobs) AS x(id)
     WHERE EXISTS (SELECT 1 FROM "applications" a WHERE a."job_id" = x.id)
        OR EXISTS (SELECT 1 FROM "matches" m WHERE m."job_id" = x.id
                    AND m."saved_at" IS NOT NULL AND m."status" IS DISTINCT FROM 'skipped')
        OR EXISTS (SELECT 1 FROM "contacts" c WHERE c."job_id" = x.id)
        OR EXISTS (SELECT 1 FROM "saved_links" l WHERE l."resolved_job_id" = x.id)
        -- A flagged posting is evidence for the person who reviews it.
        OR EXISTS (SELECT 1 FROM "posting_report_flags" f WHERE f."job_id" = x.id
                    AND (f."flagged_at" IS NOT NULL
                         OR (f."auto_flagged_at" IS NOT NULL AND f."auto_cleared_at" IS NULL)));
  PERFORM set_config('app.job_archive', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_jobs_in_use(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_jobs_in_use(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_jobs_in_use(uuid[]) TO autopilot_worker;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.job_archive = ''''', r.fn);
  END LOOP;
END $$;
