-- T-713 part 2 (docs/design/T-713.md sections 4.1 to 4.3): demand-driven enrichment. Expand only.
-- jobs.enrich_level says how much model work a job has had: 'none' (not enriched yet), 'basic'
-- (deterministic pass only: title, comp, geo; no requirements or knockouts) or 'full' (plus the
-- model requirements and knockouts). Match candidates read 'full' only. Jobs that were already
-- enriched before this migration have full enrichment, so they are backfilled to 'full'.
ALTER TABLE "jobs" ADD COLUMN "enrich_level" text DEFAULT 'none' NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_enrich_level_ck" CHECK ("enrich_level" in ('none', 'basic', 'full'));
--> statement-breakpoint
UPDATE "jobs" SET "enrich_level" = 'full' WHERE "enrich_status" = 'done';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enrich_level" IS 'class=S0 flags=';
--> statement-breakpoint
GRANT SELECT ("enrich_level") ON "jobs" TO autopilot_analytics;
--> statement-breakpoint
-- The match title recall now reads full jobs only, so it gets its own partial index. The old
-- jobs_title_recall_idx stays until a later contract migration drops it.
CREATE INDEX "jobs_title_recall_full_idx" ON "jobs" USING btree ("title_id", "last_seen_at" DESC NULLS LAST, "id")
  WHERE closed_at is null and enrich_level = 'full';
--> statement-breakpoint
-- The demand read (section 4.1): the distinct title ids of non-archived profiles of active users.
-- One SECURITY DEFINER function is the only way the worker reaches it; it returns title ids and
-- nothing else (no user, profile or count), and there is no worker policy on profile_titles or
-- users. It checks the caller holds system scope `discovery`, then opens a dedicated gate (GUC
-- app.enrich_demand) for the rest of the call. The policies below are for the migrator role only
-- and are keyed on that gate, never on the forgeable system scope, so every other definer function
-- pins the gate to '' (the loop at the end, and the catalog test in definer-gates.int.test.ts).
-- The users table has no sign-in time yet, so "active" is status 'active' and not deleted; the
-- 30-day sign-in rule waits for that column (follow-up in the PR).
GRANT SELECT ("id", "status", "deleted_at") ON "users" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "archived_at") ON "profiles" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("profile_id", "title_id") ON "profile_titles" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "users_enrich_demand_select" ON "users" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.enrich_demand', true) = 'on');
--> statement-breakpoint
CREATE POLICY "profiles_enrich_demand_select" ON "profiles" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.enrich_demand', true) = 'on');
--> statement-breakpoint
CREATE POLICY "profile_titles_enrich_demand_select" ON "profile_titles" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.enrich_demand', true) = 'on');
--> statement-breakpoint
CREATE FUNCTION app_enrich_active_titles()
  RETURNS TABLE (title_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = '' SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'discovery' THEN
    RAISE EXCEPTION 'active titles require system scope discovery' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.enrich_demand', 'on', true);
  RETURN QUERY
    SELECT DISTINCT pt."title_id"
      FROM "profile_titles" pt
      JOIN "profiles" p ON p."id" = pt."profile_id"
      JOIN "users" u ON u."id" = p."user_id"
     WHERE pt."title_id" IS NOT NULL AND p."archived_at" IS NULL
       AND u."status" = 'active' AND u."deleted_at" IS NULL;
  PERFORM set_config('app.enrich_demand', '', true);
END $$;
--> statement-breakpoint
-- Owned by the definer role, so the migrator-only policies above (and nothing wider) apply inside.
ALTER FUNCTION app_enrich_active_titles() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrich_active_titles() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrich_active_titles() TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname <> 'app_enrich_active_titles'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.enrich_demand = ''''', r.fn);
  END LOOP;
END $$;
