-- T-953 part 2d (docs/design/T-953.md D5): the watcher's database-side host check, a changed-page task that
-- follows the newest change, and the read behind the 14-day overdue alarm. Expand only (CREATE OR REPLACE keeps
-- every owner and grant of the part 2b functions).
-- terms_watch_host_ok: the host of an https URL must be exactly one of the register's terms-page hosts. A test
-- ties this list to TERMS_WATCH_HOSTS, so a register edit that adds a host fails until this list follows.
CREATE FUNCTION terms_watch_host_ok(p_url text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT lower(substring(p_url from '^https://([^/:?#@]+)(/|$)')) = ANY (ARRAY['jobs.workable.com', 'my.greenhouse.io', 'workday.com', 'www.ashbyhq.com', 'www.lever.co', 'www.smartrecruiters.com'])
$$
--> statement-breakpoint
ALTER FUNCTION terms_watch_host_ok(text) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION terms_watch_host_ok(text) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_watch_host_ok(text) TO autopilot_worker
--> statement-breakpoint
CREATE OR REPLACE FUNCTION terms_watch_last(p_url text) RETURNS TABLE (last_hash text, failures_in_a_row integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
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
AS $$
#variable_conflict use_column
DECLARE
  v_fail integer := 0;
  r record;
BEGIN
  IF p_url IS NULL OR length(p_url) > 500 OR p_url !~ '^https://[a-z0-9][a-z0-9.-]*(/[^ ]*)?$' OR NOT terms_watch_host_ok(p_url) THEN
    RAISE EXCEPTION 'invalid url' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR r IN SELECT s."text_hash" FROM "terms_page_snapshots" s WHERE s."url" = p_url
           ORDER BY s."fetched_at" DESC, s."id" DESC LIMIT 3 LOOP
    EXIT WHEN r."text_hash" IS NOT NULL;
    v_fail := v_fail + 1;
  END LOOP;
  RETURN QUERY
  SELECT (SELECT s."text_hash" FROM "terms_page_snapshots" s
           WHERE s."url" = p_url AND s."text_hash" IS NOT NULL
           ORDER BY s."fetched_at" DESC, s."id" DESC LIMIT 1), v_fail;
END
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION terms_watch_record(p_url text, p_status integer, p_text_hash text, p_text text, p_fetched_at timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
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
AS $$
BEGIN
  IF p_url IS NULL OR length(p_url) > 500 OR p_url !~ '^https://[a-z0-9][a-z0-9.-]*(/[^ ]*)?$' OR NOT terms_watch_host_ok(p_url) OR p_fetched_at IS NULL
     OR (p_status IS NOT NULL AND p_status NOT BETWEEN 100 AND 599)
     OR (p_text_hash IS NULL) <> (p_text IS NULL)
     OR (p_text_hash IS NOT NULL AND p_text_hash !~ '^[0-9a-f]{64}$')
     OR length(p_text) > 262144 THEN
    RAISE EXCEPTION 'invalid fetch record' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "terms_page_snapshots" ("url", "http_status", "text_hash", "normalised_text", "fetched_at")
  VALUES (p_url, p_status, p_text_hash, p_text, p_fetched_at);
  DELETE FROM "terms_page_snapshots" d
   WHERE d."url" = p_url
     AND d."id" NOT IN (SELECT s."id" FROM "terms_page_snapshots" s WHERE s."url" = p_url
                         ORDER BY s."fetched_at" DESC, s."id" DESC LIMIT 12)
     AND d."id" IS DISTINCT FROM (SELECT g."id" FROM "terms_page_snapshots" g
                                   WHERE g."url" = p_url AND g."text_hash" IS NOT NULL
                                   ORDER BY g."fetched_at" DESC, g."id" DESC LIMIT 1);
END
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION terms_watch_open_task(p_url text, p_kind text, p_entries text[], p_old_hash text, p_new_hash text, p_opened_at timestamptz) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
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
AS $$
DECLARE
  v_id uuid;
  v_inserted boolean;
BEGIN
  IF p_url IS NULL OR length(p_url) > 500 OR p_url !~ '^https://[a-z0-9][a-z0-9.-]*(/[^ ]*)?$' OR NOT terms_watch_host_ok(p_url) OR p_opened_at IS NULL
     OR p_kind IS NULL OR p_kind NOT IN ('changed', 'unreachable', 'reread_due')
     OR p_entries IS NULL OR cardinality(p_entries) NOT BETWEEN 1 AND 50
     OR (p_old_hash IS NOT NULL AND p_old_hash !~ '^[0-9a-f]{64}$')
     OR (p_new_hash IS NOT NULL AND p_new_hash !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid review task' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "terms_review_tasks" ("url", "kind", "entries", "old_hash", "new_hash", "opened_at")
  VALUES (p_url, p_kind, p_entries, p_old_hash, p_new_hash, p_opened_at)
  ON CONFLICT ("url", "kind") WHERE "closed_at" IS NULL DO UPDATE
    SET "new_hash" = CASE WHEN p_kind = 'changed' THEN EXCLUDED."new_hash" ELSE "terms_review_tasks"."new_hash" END,
        "updated_at" = now()
    WHERE p_kind = 'changed' AND "terms_review_tasks"."new_hash" IS DISTINCT FROM EXCLUDED."new_hash"
  RETURNING "id", (xmax = 0) INTO v_id, v_inserted;
  RETURN COALESCE(v_inserted, false);
END
$$
--> statement-breakpoint
CREATE FUNCTION terms_watch_overdue(p_now timestamptz, p_days integer) RETURNS TABLE (url text, kind text, opened_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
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
AS $$
#variable_conflict use_column
BEGIN
  IF p_now IS NULL OR p_days IS NULL OR p_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'invalid overdue window' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  SELECT t."url", t."kind", t."opened_at" FROM "terms_review_tasks" t
   WHERE t."closed_at" IS NULL AND t."opened_at" <= p_now - make_interval(days => p_days)
   ORDER BY t."opened_at", t."id" LIMIT 100;
END $$
--> statement-breakpoint
ALTER FUNCTION terms_watch_overdue(timestamptz, integer) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION terms_watch_overdue(timestamptz, integer) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_watch_overdue(timestamptz, integer) TO autopilot_worker
