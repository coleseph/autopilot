-- T-716 part 1 (docs/design/T-716.md sections 5 and 6, review conditions in section 11): scanning
-- moves out of the request. Expand only. `complete` records the S3 version it saw and enqueues
-- `files.scan`; the worker promotes only that version (compare-and-set on scan_version_id).
ALTER TABLE "files" ADD COLUMN "scan_requested_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "scan_version_id" text;
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "scan_attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_scan_version_id_ck" CHECK ("scan_version_id" IS NULL OR char_length("scan_version_id") <= 1024);
--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_scan_attempts_ck" CHECK ("scan_attempts" >= 0);
--> statement-breakpoint
COMMENT ON COLUMN "files"."scan_requested_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "files"."scan_version_id" IS 'class=S1 flags=F';
--> statement-breakpoint
COMMENT ON COLUMN "files"."scan_attempts" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("scan_requested_at", "scan_attempts") ON "files" TO autopilot_analytics;
--> statement-breakpoint
-- The sweep and the stalled-scan check read only pending rows, oldest first.
CREATE INDEX "files_pending_created_idx" ON "files" ("created_at") WHERE "scan_status" = 'pending';
--> statement-breakpoint
-- System scope `files_sweep` (worker only) reaches pending rows across users through four SECURITY
-- DEFINER functions, the same shape as the audio sweeper (migration 0043): a system scope is a
-- setting any caller can make, so the policies below are for the migrator role only and are keyed
-- on a gate (app.files_sweep) that the functions open for the length of one call. Every row the
-- policies admit is `pending`: a clean or quarantined row is invisible and untouchable here.
CREATE POLICY "files_sweep_select" ON "files" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.files_sweep', true) = 'on' AND "scan_status" = 'pending');
--> statement-breakpoint
CREATE POLICY "files_sweep_delete" ON "files" FOR DELETE TO autopilot_migrator
  USING (current_setting('app.files_sweep', true) = 'on' AND "scan_status" = 'pending'
         AND "created_at" < now() - interval '24 hours');
--> statement-breakpoint
CREATE POLICY "files_sweep_update" ON "files" FOR UPDATE TO autopilot_migrator
  USING (current_setting('app.files_sweep', true) = 'on' AND "scan_status" = 'pending'
         AND "scan_requested_at" < now() - interval '1 hour' AND "scan_attempts" < 5)
  WITH CHECK (current_setting('app.files_sweep', true) = 'on' AND "scan_status" = 'pending');
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "object_key", "created_at", "scan_status", "scan_requested_at", "scan_attempts") ON "files" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("scan_attempts") ON "files" TO autopilot_migrator;
--> statement-breakpoint
-- Pending rows older than 24 h (DB clock): ids and object keys only, oldest first.
CREATE FUNCTION app_files_sweep_due(p_limit integer)
  RETURNS TABLE (file_id uuid, user_id uuid, storage_key text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'files_sweep' THEN
    RAISE EXCEPTION 'files sweep requires system scope files_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.files_sweep', 'on', true);
  RETURN QUERY
    SELECT f."id", f."user_id", f."object_key" FROM "files" f
     WHERE f."scan_status" = 'pending' AND f."created_at" < now() - interval '24 hours'
     ORDER BY f."created_at", f."id"
     LIMIT p_limit;
  PERFORM set_config('app.files_sweep', '', true);
END $$;
--> statement-breakpoint
-- Called after every version of the quarantine object is gone. Deletes only rows that are still
-- pending and still past 24 h, so a row promoted in between survives.
CREATE FUNCTION app_files_sweep_done(p_file_ids uuid[])
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = ''
AS $$
DECLARE
  n integer;
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'files_sweep' THEN
    RAISE EXCEPTION 'files sweep requires system scope files_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_file_ids IS NULL OR cardinality(p_file_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 files' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.files_sweep', 'on', true);
  DELETE FROM "files" WHERE "id" = ANY (p_file_ids);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.files_sweep', '', true);
  RETURN n;
END $$;
--> statement-breakpoint
-- Scans requested over an hour ago that are still pending, under the attempts cap (5, section 11).
CREATE FUNCTION app_files_sweep_stalled(p_limit integer)
  RETURNS TABLE (file_id uuid, user_id uuid, scan_attempts integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'files_sweep' THEN
    RAISE EXCEPTION 'files sweep requires system scope files_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.files_sweep', 'on', true);
  RETURN QUERY
    SELECT f."id", f."user_id", f."scan_attempts" FROM "files" f
     WHERE f."scan_status" = 'pending' AND f."scan_requested_at" < now() - interval '1 hour'
       AND f."scan_attempts" < 5
     ORDER BY f."scan_requested_at", f."id"
     LIMIT p_limit;
  PERFORM set_config('app.files_sweep', '', true);
END $$;
--> statement-breakpoint
-- Counts one more attempt for rows that are stalled and under the cap; returns how many.
CREATE FUNCTION app_files_sweep_bump(p_file_ids uuid[])
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = ''
AS $$
DECLARE
  n integer;
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'files_sweep' THEN
    RAISE EXCEPTION 'files sweep requires system scope files_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_file_ids IS NULL OR cardinality(p_file_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 files' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.files_sweep', 'on', true);
  UPDATE "files" SET "scan_attempts" = "scan_attempts" + 1 WHERE "id" = ANY (p_file_ids);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.files_sweep', '', true);
  RETURN n;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_files_sweep_due(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_files_sweep_done(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_files_sweep_stalled(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_files_sweep_bump(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_files_sweep_due(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_files_sweep_done(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_files_sweep_stalled(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_files_sweep_bump(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_files_sweep_due(integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_files_sweep_done(uuid[]) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_files_sweep_stalled(integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_files_sweep_bump(uuid[]) TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname NOT IN ('app_files_sweep_due', 'app_files_sweep_done', 'app_files_sweep_stalled', 'app_files_sweep_bump')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.files_sweep = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
SELECT app_breakglass_cover();
