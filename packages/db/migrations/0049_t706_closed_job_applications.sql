-- T-706 part 2: applications that point at a closed job must surface in needs-you. Expand only.
-- The sweep needs the ids of applications of any user whose job has closed. One SECURITY DEFINER
-- function is the only way the worker reaches them; it returns user and application ids, nothing
-- else, and only for applications still before submission. It checks the caller holds system scope
-- `job_closure`, then opens a dedicated gate (GUC app.job_closure) for the rest of the call. The
-- policy below is for the migrator role only and is keyed on that gate, never on the forgeable
-- system scope, so every other definer function pins the gate to '' (the loop at the end, and the
-- catalog test in definer-gates.int.test.ts).
GRANT SELECT ("closed_at") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "applications_job_closure_select" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.job_closure', true) = 'on'
         AND "state" IN ('discovered', 'matched', 'queued', 'drafting', 'drafted',
                         'awaiting_review', 'auto_ready', 'manual_prep'));
--> statement-breakpoint
CREATE FUNCTION app_closed_job_applications(p_limit integer)
  RETURNS TABLE (user_id uuid, application_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'job_closure' THEN
    RAISE EXCEPTION 'closed-job sweep requires system scope job_closure' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.job_closure', 'on', true);
  RETURN QUERY
    SELECT a."user_id", a."id" FROM "applications" a
      JOIN "jobs" j ON j."id" = a."job_id"
     WHERE j."closed_at" IS NOT NULL AND j."closed_at" <= now()
     ORDER BY j."closed_at", a."id"
     LIMIT p_limit;
  PERFORM set_config('app.job_closure', '', true);
END $$;
--> statement-breakpoint
-- Owned by the definer role, so the migrator-only policy above (and nothing wider) applies inside.
ALTER FUNCTION app_closed_job_applications(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_closed_job_applications(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_closed_job_applications(integer) TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname <> 'app_closed_job_applications'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.job_closure = ''''', r.fn);
  END LOOP;
END $$;
