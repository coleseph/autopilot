-- T-953 part 2b (docs/design/T-953.md D5): the weekly terms watcher's writes. Expand only.
-- The workers' login may do three things with the watcher's tables, each through a definer function that
-- validates its input: read the last state of one page, record one fetch (keeping the newest 12 per page and
-- the newest good one), and open one review task (at most one open task per page and kind). Nothing here can
-- touch a register entry, a confirmation or a grant: those tables are not reachable from these functions.
GRANT DELETE ON "terms_page_snapshots" TO autopilot_migrator
--> statement-breakpoint
CREATE FUNCTION terms_watch_last(p_url text) RETURNS TABLE (last_hash text, failures_in_a_row integer)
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
AS $$
#variable_conflict use_column
DECLARE
  v_fail integer := 0;
  r record;
BEGIN
  IF p_url IS NULL OR length(p_url) > 500 OR p_url !~ '^https://[a-z0-9][a-z0-9.-]*(/[^ ]*)?$' THEN
    RAISE EXCEPTION 'invalid url' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Leading failures among the newest three fetches; a good fetch ends the run.
  FOR r IN SELECT s."text_hash" FROM "terms_page_snapshots" s WHERE s."url" = p_url
           ORDER BY s."fetched_at" DESC, s."id" DESC LIMIT 3 LOOP
    EXIT WHEN r."text_hash" IS NOT NULL;
    v_fail := v_fail + 1;
  END LOOP;
  RETURN QUERY
  SELECT (SELECT s."text_hash" FROM "terms_page_snapshots" s
           WHERE s."url" = p_url AND s."text_hash" IS NOT NULL
           ORDER BY s."fetched_at" DESC, s."id" DESC LIMIT 1), v_fail;
END $$
--> statement-breakpoint
ALTER FUNCTION terms_watch_last(text) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION terms_watch_last(text) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_watch_last(text) TO autopilot_worker
--> statement-breakpoint
CREATE FUNCTION terms_watch_record(p_url text, p_status integer, p_text_hash text, p_text text, p_fetched_at timestamptz) RETURNS void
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
AS $$
BEGIN
  IF p_url IS NULL OR length(p_url) > 500 OR p_url !~ '^https://[a-z0-9][a-z0-9.-]*(/[^ ]*)?$' OR p_fetched_at IS NULL
     OR (p_status IS NOT NULL AND p_status NOT BETWEEN 100 AND 599)
     OR (p_text_hash IS NULL) <> (p_text IS NULL)
     OR (p_text_hash IS NOT NULL AND p_text_hash !~ '^[0-9a-f]{64}$')
     OR length(p_text) > 262144 THEN
    RAISE EXCEPTION 'invalid fetch record' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "terms_page_snapshots" ("url", "http_status", "text_hash", "normalised_text", "fetched_at")
  VALUES (p_url, p_status, p_text_hash, p_text, p_fetched_at);
  -- Keep the newest 12 fetches of the page and, whatever its age, the newest good one.
  DELETE FROM "terms_page_snapshots" d
   WHERE d."url" = p_url
     AND d."id" NOT IN (SELECT s."id" FROM "terms_page_snapshots" s WHERE s."url" = p_url
                         ORDER BY s."fetched_at" DESC, s."id" DESC LIMIT 12)
     AND d."id" IS DISTINCT FROM (SELECT g."id" FROM "terms_page_snapshots" g
                                   WHERE g."url" = p_url AND g."text_hash" IS NOT NULL
                                   ORDER BY g."fetched_at" DESC, g."id" DESC LIMIT 1);
END $$
--> statement-breakpoint
ALTER FUNCTION terms_watch_record(text, integer, text, text, timestamptz) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION terms_watch_record(text, integer, text, text, timestamptz) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_watch_record(text, integer, text, text, timestamptz) TO autopilot_worker
--> statement-breakpoint
CREATE FUNCTION terms_watch_open_task(p_url text, p_kind text, p_entries text[], p_old_hash text, p_new_hash text, p_opened_at timestamptz) RETURNS boolean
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
AS $$
DECLARE v_id uuid;
BEGIN
  IF p_url IS NULL OR length(p_url) > 500 OR p_url !~ '^https://[a-z0-9][a-z0-9.-]*(/[^ ]*)?$' OR p_opened_at IS NULL
     OR p_kind IS NULL OR p_kind NOT IN ('changed', 'unreachable', 'reread_due')
     OR p_entries IS NULL OR cardinality(p_entries) NOT BETWEEN 1 AND 50
     OR (p_old_hash IS NOT NULL AND p_old_hash !~ '^[0-9a-f]{64}$')
     OR (p_new_hash IS NOT NULL AND p_new_hash !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid review task' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "terms_review_tasks" ("url", "kind", "entries", "old_hash", "new_hash", "opened_at")
  VALUES (p_url, p_kind, p_entries, p_old_hash, p_new_hash, p_opened_at)
  ON CONFLICT ("url", "kind") WHERE "closed_at" IS NULL DO NOTHING
  RETURNING "id" INTO v_id;
  RETURN v_id IS NOT NULL;
END $$
--> statement-breakpoint
ALTER FUNCTION terms_watch_open_task(text, text, text[], text, text, timestamptz) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION terms_watch_open_task(text, text, text[], text, text, timestamptz) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION terms_watch_open_task(text, text, text[], text, text, timestamptz) TO autopilot_worker
