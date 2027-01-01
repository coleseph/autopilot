-- T-956 part 6: finding applications left in `drafted` with nothing running. Expand only.
-- A drafted application is moved on by a workflow (`application.draft` or
-- `application.prepare_answers`). When that run ends in an error, or its outbox row goes dead,
-- the application stays `drafted` and nothing notices. The recovery job needs the ids of such
-- applications of any user. One SECURITY DEFINER function is the only way the worker reaches them
-- (the pattern of migration 0049): it returns user and application ids, nothing else. It checks
-- the caller holds system scope `drafted_recovery` with no user, then opens a dedicated gate
-- (GUC app.drafted_recovery) for the rest of the call. The two policies below are for the
-- migrator role only and are keyed on that gate, never on the forgeable system scope, so every
-- definer function pins the gate to '' (the loop at the end, and definer-gates.int.test.ts).
-- The definer role reads only these columns. An outbox payload holds ids and enums only (S1).
GRANT SELECT ("id", "user_id", "state", "updated_at", "send_after") ON "applications" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "topic", "status", "payload") ON "outbox" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "applications_drafted_recovery_gate" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.drafted_recovery', true) = 'on' AND "state" = 'drafted');
--> statement-breakpoint
-- outbox has forced row security: the function sees only the rows that can still start one of the
-- two workflows, and only while its gate is on.
CREATE POLICY "outbox_drafted_recovery_gate" ON "outbox" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.drafted_recovery', true) = 'on' AND "status" = 'pending'
         AND "topic" IN ('workflow.draft', 'workflow.prepare_answers'));
--> statement-breakpoint
-- Both arguments are clamped here, whatever the caller passes: at least 15 minutes old, 1 to 1000
-- rows. The age is measured from the later of the last change and the day a deferred application
-- waits for. A pending row (a delayed one too) means a workflow will still start; a dead or
-- delivered row does not count, a dead row being one of the two cases this function exists for.
CREATE FUNCTION app_stuck_drafted_applications(p_age_minutes integer, p_limit integer)
  RETURNS TABLE (user_id uuid, application_id uuid)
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
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = '' SET app.job_archive = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
AS $$
#variable_conflict use_column
DECLARE
  v_before timestamptz := now() - make_interval(mins => GREATEST(COALESCE(p_age_minutes, 30), 15));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000);
BEGIN
  IF app_current_user_id() IS NOT NULL
     OR app_current_system_scope() IS DISTINCT FROM 'drafted_recovery' THEN
    RAISE EXCEPTION 'drafted recovery requires system scope drafted_recovery' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.drafted_recovery', 'on', true);
  RETURN QUERY
    SELECT a."user_id", a."id" FROM "applications" a
     WHERE a."state" = 'drafted'
       AND GREATEST(a."updated_at", COALESCE(a."send_after", a."updated_at")) < v_before
       AND NOT EXISTS (
         SELECT 1 FROM "outbox" o
          WHERE o."user_id" = a."user_id" AND o."status" = 'pending'
            AND o."topic" IN ('workflow.draft', 'workflow.prepare_answers')
            AND o."payload" ->> 'applicationId' = a."id"::text)
     ORDER BY GREATEST(a."updated_at", COALESCE(a."send_after", a."updated_at")), a."id"
     LIMIT v_limit;
  PERFORM set_config('app.drafted_recovery', '', true);
END $$;
--> statement-breakpoint
-- Owned by the definer role, so the migrator-only policies above (and nothing wider) apply inside.
ALTER FUNCTION app_stuck_drafted_applications(integer, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_stuck_drafted_applications(integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_stuck_drafted_applications(integer, integer) TO autopilot_worker;
--> statement-breakpoint
-- The new gate is pinned on every definer function, this one included: it opens it in its own body.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.drafted_recovery = ''''', r.fn);
  END LOOP;
END $$;
