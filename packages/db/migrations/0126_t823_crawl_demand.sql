-- T-823 (F-49): which boards are in demand, so the crawl checks them at the demand cadence (every
-- 6 hours at most) instead of the base one. A board is in demand when one of its open jobs has a
-- title that an active profile targets, or when someone has a live application on one of its jobs.
--
-- The crawl worker (system scope `discovery`) has no policy on profiles, profile titles, users or
-- applications, and gets none. It calls one SECURITY DEFINER function that answers yes or no for
-- one board: no user, profile, title or application leaves it. Profiles and users are read behind
-- the existing gate `app.enrich_demand` (migration 0066); applications behind a new gate,
-- `app.crawl_demand`, that only this function opens and every other definer function pins.
GRANT SELECT ("board_id") ON "jobs" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("job_id", "state") ON "applications" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "applications_crawl_demand_gate" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.crawl_demand', true) = 'on');--> statement-breakpoint
CREATE FUNCTION app_crawl_board_demand(p_board uuid) RETURNS boolean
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
  SET app.crawl_demand = ''
AS $$
#variable_conflict use_column
DECLARE
  v_demand boolean;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'discovery' THEN
    RAISE EXCEPTION 'board demand needs system scope discovery and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_board IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.enrich_demand', 'on', true);
  PERFORM set_config('app.crawl_demand', 'on', true);
  SELECT
    EXISTS (
      SELECT 1
        FROM "jobs" j
        JOIN "profile_titles" pt ON pt."title_id" = j."title_id"
        JOIN "profiles" p ON p."id" = pt."profile_id"
        JOIN "users" u ON u."id" = p."user_id"
       WHERE j."board_id" = p_board AND j."closed_at" IS NULL
         AND p."archived_at" IS NULL AND u."status" = 'active' AND u."deleted_at" IS NULL)
    OR EXISTS (
      SELECT 1
        FROM "jobs" j
        JOIN "applications" a ON a."job_id" = j."id"
       WHERE j."board_id" = p_board
         AND a."state" NOT IN ('discovered', 'matched', 'skipped', 'rejected', 'withdrawn', 'failed_final', 'ghosted'))
    INTO v_demand;
  PERFORM set_config('app.enrich_demand', '', true);
  PERFORM set_config('app.crawl_demand', '', true);
  RETURN coalesce(v_demand, false);
END $$;--> statement-breakpoint
ALTER FUNCTION app_crawl_board_demand(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_crawl_board_demand(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_crawl_board_demand(uuid) TO autopilot_worker;--> statement-breakpoint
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
    EXECUTE format('ALTER FUNCTION %s SET app.crawl_demand = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
-- The demand check joins profile_titles by title once per claimed board.
CREATE INDEX "profile_titles_title_idx" ON "profile_titles" USING btree ("title_id");
