-- T-602 part 3b (docs/design/T-602.md section 3): the audio sweeper. Expand only.
-- Two SECURITY DEFINER functions are the only way the worker reaches the rows, and they return or
-- touch nothing but file ids, object keys and the audio link of a session:
--   app_audio_sweep_due(limit)  lists purpose='audio' files older than 23 h 30 min (DB clock),
--                               whatever their scan status: ids and object keys only.
--   app_audio_sweep_done(ids)   after the objects are gone from both buckets, unlinks the
--                               sessions and deletes the due file rows.
-- Both check the caller holds system scope `audio_sweep`, then open a dedicated gate (GUC
-- app.audio_sweep) for the rest of the call. The policies below are for the migrator role only and
-- are keyed on that gate, never on the forgeable system scope: any caller can set a custom GUC, so
-- every other definer function pins the gate to '' (the loop at the end, and the catalog test in
-- definer-gates.int.test.ts). Column grants limit the policies to the audio columns, so a function
-- bug cannot read a transcript or judgement.
CREATE POLICY "files_audio_sweep_select" ON "files" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.audio_sweep', true) = 'on' AND "purpose" = 'audio'
         AND "created_at" < now() - interval '23 hours 30 minutes');
--> statement-breakpoint
CREATE POLICY "files_audio_sweep_delete" ON "files" FOR DELETE TO autopilot_migrator
  USING (current_setting('app.audio_sweep', true) = 'on' AND "purpose" = 'audio'
         AND "created_at" < now() - interval '23 hours 30 minutes');
--> statement-breakpoint
-- Postgres also checks an UPDATE's new row against the SELECT policy, so it admits a session after
-- the unlink; it admits voice sessions only (those that had or have audio).
CREATE POLICY "practice_sessions_audio_sweep_select" ON "practice_sessions" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.audio_sweep', true) = 'on'
         AND ("audio_file_id" IS NOT NULL OR "audio_deleted_at" IS NOT NULL));
--> statement-breakpoint
CREATE POLICY "practice_sessions_audio_sweep_update" ON "practice_sessions" FOR UPDATE TO autopilot_migrator
  USING (current_setting('app.audio_sweep', true) = 'on' AND "audio_file_id" IS NOT NULL)
  WITH CHECK (current_setting('app.audio_sweep', true) = 'on' AND "audio_file_id" IS NULL
              AND "audio_deleted_at" IS NOT NULL);
--> statement-breakpoint
GRANT SELECT ("id", "purpose", "object_key", "created_at") ON "files" TO autopilot_migrator;
--> statement-breakpoint
GRANT DELETE ON "files" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "audio_file_id", "audio_deleted_at") ON "practice_sessions" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("audio_file_id", "audio_deleted_at") ON "practice_sessions" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_audio_sweep_due(p_limit integer)
  RETURNS TABLE (file_id uuid, storage_key text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'audio_sweep' THEN
    RAISE EXCEPTION 'audio sweep requires system scope audio_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.audio_sweep', 'on', true);
  RETURN QUERY
    SELECT f."id", f."object_key" FROM "files" f
     WHERE f."purpose" = 'audio' AND f."created_at" < now() - interval '23 hours 30 minutes'
     ORDER BY f."created_at", f."id"
     LIMIT p_limit;
  PERFORM set_config('app.audio_sweep', '', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION app_audio_sweep_done(p_file_ids uuid[])
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = ''
AS $$
DECLARE
  n integer;
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'audio_sweep' THEN
    RAISE EXCEPTION 'audio sweep requires system scope audio_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_file_ids IS NULL OR cardinality(p_file_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 files' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.audio_sweep', 'on', true);
  UPDATE "practice_sessions" SET "audio_file_id" = NULL, "audio_deleted_at" = now()
   WHERE "audio_file_id" = ANY (p_file_ids)
     AND EXISTS (SELECT 1 FROM "files" f WHERE f."id" = "practice_sessions"."audio_file_id");
  DELETE FROM "files" WHERE "id" = ANY (p_file_ids);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.audio_sweep', '', true);
  RETURN n;
END $$;
--> statement-breakpoint
-- Owned by the definer role, so the migrator-only policies above (and nothing wider) apply inside.
ALTER FUNCTION app_audio_sweep_due(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_audio_sweep_done(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audio_sweep_due(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audio_sweep_done(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audio_sweep_due(integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audio_sweep_done(uuid[]) TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname NOT IN ('app_audio_sweep_due', 'app_audio_sweep_done')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.audio_sweep = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
SELECT app_breakglass_cover();
