-- T-718 part 4: the operations snapshot (docs/design/T-718.md D5, section 3.4). Expand only.
-- One SECURITY DEFINER function, app_ops_snapshot, returns aggregates for the dashboard gauges:
-- outbox lag and counts by topic, scheduler age since the last good run by job, the share of
-- fresh discovery boards, and the age of the oldest application waiting to be drafted. It checks
-- the caller holds system scope `ops_metrics` and no user, then opens a dedicated gate (GUC
-- app.ops_metrics) for the one read. The policies below are SELECT-only, for the migrator role
-- only, and keyed on that gate, never on the forgeable system scope, so every other definer pins
-- the gate to '' (the loop at the end, and the catalog test in definer-gates.int.test.ts). The
-- function returns numbers, never an id, a user or a row. The keys of its two maps are the
-- catalog tokens the caller passes in (contracts outbox topics and SCHEDULED_JOBS names), never a
-- value read from a row (watchdog condition 2 on #321): a topic or job outside the catalog is not
-- reported at all.
GRANT SELECT ("topic", "status", "available_at") ON "outbox" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("name", "last_ok_at", "created_at") ON "job_runs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("retired_at", "failure_count", "last_checked_at", "refresh_interval_s")
  ON "company_boards" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("state", "state_changed_at", "updated_at") ON "applications" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "outbox_ops_metrics" ON "outbox" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.ops_metrics', true) = 'on');
--> statement-breakpoint
CREATE POLICY "job_runs_ops_metrics" ON "job_runs" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.ops_metrics', true) = 'on');
--> statement-breakpoint
-- Only the two states on the accept-to-review path: the gate opens no other application row.
CREATE POLICY "applications_ops_metrics" ON "applications" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.ops_metrics', true) = 'on' AND "state" IN ('queued', 'drafting'));
--> statement-breakpoint
CREATE FUNCTION app_ops_snapshot(p_topics text[], p_jobs text[])
  RETURNS TABLE (oldest_pending_seconds integer, dead integer, pending_by_topic jsonb,
                 last_ok_age_by_job jsonb, boards_active integer, boards_fresh integer,
                 backlog_oldest_seconds integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'ops_metrics' THEN
    RAISE EXCEPTION 'ops snapshot needs system scope ops_metrics and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_topics IS NULL OR p_jobs IS NULL OR cardinality(p_topics) > 200 OR cardinality(p_jobs) > 200
     OR EXISTS (SELECT 1 FROM unnest(p_topics || p_jobs) k WHERE k IS NULL OR k !~ '^[a-z_]{1,32}\.[a-z_]{1,48}$') THEN
    RAISE EXCEPTION 'topics and jobs must be up to 200 catalog tokens each' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.ops_metrics', 'on', true);
  RETURN QUERY
  SELECT
    -- Only rows already due: a row backing off to a later available_at is not lag.
    coalesce((SELECT extract(epoch FROM now() - min(o."available_at"))::integer
                FROM "outbox" o WHERE o."status" = 'pending' AND o."available_at" <= now()), 0),
    (SELECT count(*)::integer FROM "outbox" o WHERE o."status" = 'dead'),
    -- Every catalog topic, 0 when it has nothing pending.
    coalesce((SELECT jsonb_object_agg(t.topic,
                       (SELECT count(*)::integer FROM "outbox" o
                         WHERE o."status" = 'pending' AND o."topic" = t.topic))
                FROM (SELECT DISTINCT unnest(p_topics) AS topic) t), '{}'::jsonb),
    -- Catalog jobs that have a job_runs row (a job never claimed has no age yet).
    coalesce((SELECT jsonb_object_agg(j."name",
                       greatest(0, extract(epoch FROM now() - coalesce(j."last_ok_at", j."created_at"))::integer))
                FROM "job_runs" j WHERE j."name" = ANY (p_jobs)), '{}'::jsonb),
    (SELECT count(*)::integer FROM "company_boards" b WHERE b."retired_at" IS NULL),
    -- Fresh: no failure since the last good refresh, checked within twice its cadence.
    (SELECT count(*)::integer FROM "company_boards" b
      WHERE b."retired_at" IS NULL AND b."failure_count" = 0
        AND b."last_checked_at" >= now() - make_interval(secs => 2 * b."refresh_interval_s")),
    coalesce((SELECT greatest(0, extract(epoch FROM now() - min(coalesce(a."state_changed_at", a."updated_at")))::integer)
                FROM "applications" a WHERE a."state" IN ('queued', 'drafting')), 0);
  PERFORM set_config('app.ops_metrics', '', true);
END $$;
--> statement-breakpoint
-- Owned by the definer role, so the migrator-only policies above (and nothing wider) apply inside.
ALTER FUNCTION app_ops_snapshot(text[], text[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_ops_snapshot(text[], text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ops_snapshot(text[], text[]) TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname <> 'app_ops_snapshot'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.ops_metrics = ''''', r.fn);
  END LOOP;
END $$;
