-- T-705 part 3: the match fan-out (docs/design/T-705.md section 5). Expand only.
-- One SECURITY DEFINER function, app_match_fanout, turns "requested" profiles (an edit) and
-- profiles with a newly enriched job on one of their titles (a cycle) into workflow.match_profile
-- outbox rows: per profile and database hour, at most one edit row and one cycle row (keys
-- match_profile:<profile>:edit|cycle:<hour>). It checks the caller holds
-- system scope `match_fanout` and no user, then opens a dedicated gate (GUC app.match_fanout) for
-- the rest of the call. The policies below are for the migrator role only and are keyed on that
-- gate, never on the forgeable system scope, so every other definer function pins the gate to ''
-- (the loop at the end, and the catalog test in definer-gates.int.test.ts). The function returns
-- three counts, never a user id or a row.
GRANT SELECT ("match_requested_at", "match_enqueued_at", "last_matched_at"),
  UPDATE ("match_enqueued_at") ON "profiles" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("last_active_at") ON "users" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("title_id") ON "profile_titles" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("title_id", "enrich_status", "enriched_at") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("idempotency_key"), INSERT ("user_id", "topic", "payload", "idempotency_key", "status")
  ON "outbox" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "profiles_match_fanout" ON "profiles" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.match_fanout', true) = 'on');
--> statement-breakpoint
CREATE POLICY "profiles_match_fanout_stamp" ON "profiles" FOR UPDATE TO autopilot_migrator
  USING (current_setting('app.match_fanout', true) = 'on')
  WITH CHECK (current_setting('app.match_fanout', true) = 'on');
--> statement-breakpoint
CREATE POLICY "users_match_fanout" ON "users" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.match_fanout', true) = 'on');
--> statement-breakpoint
CREATE POLICY "profile_titles_match_fanout" ON "profile_titles" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.match_fanout', true) = 'on');
--> statement-breakpoint
-- Only match runs: the gate opens no other topic's rows, for reading or writing.
CREATE POLICY "outbox_match_fanout" ON "outbox" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.match_fanout', true) = 'on' AND "topic" = 'workflow.match_profile');
--> statement-breakpoint
CREATE POLICY "outbox_match_fanout_insert" ON "outbox" FOR INSERT TO autopilot_migrator
  WITH CHECK (current_setting('app.match_fanout', true) = 'on'
              AND "topic" = 'workflow.match_profile' AND "status" = 'pending');
--> statement-breakpoint
CREATE FUNCTION app_match_fanout(p_batch integer, p_inactive_days integer, p_user_limit_micros bigint)
  RETURNS TABLE (enqueued integer, skipped_inactive integer, skipped_budget integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
AS $$
#variable_conflict use_column
DECLARE
  -- The bucket hour and the budget day come from the database clock, never the caller (watchdog
  -- condition 2): a skewed worker cannot mint extra buckets.
  v_hour text := to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24');
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_enqueued integer;
  v_inactive integer;
  v_budget integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'match_fanout' THEN
    RAISE EXCEPTION 'match fan-out needs system scope match_fanout and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 1000 THEN
    RAISE EXCEPTION 'batch between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  IF p_inactive_days IS NULL OR p_inactive_days < 1 OR p_inactive_days > 365 THEN
    RAISE EXCEPTION 'inactive days between 1 and 365' USING ERRCODE = 'check_violation';
  END IF;
  IF p_user_limit_micros IS NULL OR p_user_limit_micros < 1 THEN
    RAISE EXCEPTION 'user limit must be positive' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.match_fanout', 'on', true);
  -- Opened for the one budget read below and closed right after the statement.
  PERFORM set_config('app.llm_budget', 'on', true);
  WITH state AS (
    SELECT p."id", p."user_id", p."last_matched_at", p."match_requested_at",
           -- A run is pending while it is newer than the last finished run and under 2 hours old.
           -- A failed, dead or never-started run stops counting after 2 hours (watchdog
           -- condition 1), and is re-enqueued in a later hour's bucket.
           -- Never-enqueued (NULL) is not pending.
           coalesce(p."match_enqueued_at" > coalesce(p."last_matched_at", '-infinity')
                    AND p."match_enqueued_at" >= now() - interval '2 hours', false) AS pending,
           p."match_enqueued_at"
      FROM "profiles" p
     WHERE p."archived_at" IS NULL
  ), due AS (
    SELECT s."id", s."user_id", s."last_matched_at",
           CASE WHEN s."match_requested_at" > coalesce(s."last_matched_at", '-infinity')
                 AND (s."match_requested_at" > coalesce(s."match_enqueued_at", '-infinity') OR NOT s.pending)
                THEN 'edit' ELSE 'cycle' END AS kind
      FROM state s
     WHERE (s."match_requested_at" > coalesce(s."last_matched_at", '-infinity')
            AND (s."match_requested_at" > coalesce(s."match_enqueued_at", '-infinity') OR NOT s.pending))
        OR (NOT s.pending AND EXISTS (
              SELECT 1 FROM "profile_titles" pt JOIN "jobs" j ON j."title_id" = pt."title_id"
               WHERE pt."profile_id" = s."id" AND j."closed_at" IS NULL AND j."enrich_status" = 'done'
                 AND j."enriched_at" > coalesce(s."last_matched_at", '-infinity')))
  ), classified AS (
    SELECT d.*, 'match_profile:' || d."id"::text || ':' || d.kind || ':' || v_hour AS key,
           -- Never seen (NULL last_active_at) counts as inactive.
           coalesce(u."status" = 'active'
                    AND u."last_active_at" >= now() - make_interval(days => p_inactive_days), false) AS active,
           EXISTS (SELECT 1 FROM "llm_spend_days" b
                    WHERE b."user_id" = d."user_id" AND b."route" IS NULL AND b."day" = v_day
                      AND b."spent_micros" >= p_user_limit_micros) AS over_budget
      FROM due d JOIN "users" u ON u."id" = d."user_id"
  ), picked AS (
    -- A profile whose key for this hour already exists (an edit after this hour's run) waits for
    -- the next hour's bucket; it is left out here so it never fills a batch.
    SELECT c.* FROM classified c
     WHERE c.active AND NOT c.over_budget
       AND NOT EXISTS (SELECT 1 FROM "outbox" o WHERE o."idempotency_key" = c.key)
     ORDER BY c."last_matched_at" NULLS FIRST, c."id"
     LIMIT p_batch
  ), ins AS (
    INSERT INTO "outbox" ("user_id", "topic", "payload", "idempotency_key", "status")
    SELECT k."user_id", 'workflow.match_profile',
           jsonb_build_object('userId', k."user_id", 'profileId', k."id"), k.key, 'pending'
      FROM picked k
    ON CONFLICT ("idempotency_key") DO NOTHING
    RETURNING "idempotency_key"
  ), stamped AS (
    -- Only the rows actually inserted: a conflict means the run is already queued this hour.
    UPDATE "profiles" p SET "match_enqueued_at" = now()
      FROM ins i, picked k
     WHERE k.key = i."idempotency_key" AND p."id" = k."id"
    RETURNING p."id"
  )
  SELECT (SELECT count(*) FROM stamped)::integer,
         (count(*) FILTER (WHERE NOT c.active))::integer,
         (count(*) FILTER (WHERE c.active AND c.over_budget))::integer
    INTO v_enqueued, v_inactive, v_budget
    FROM classified c;
  PERFORM set_config('app.llm_budget', '', true);
  PERFORM set_config('app.match_fanout', '', true);
  RETURN QUERY SELECT v_enqueued, v_inactive, v_budget;
END $$;
--> statement-breakpoint
-- Owned by the definer role, so the migrator-only policies above (and nothing wider) apply inside.
ALTER FUNCTION app_match_fanout(integer, integer, bigint) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_match_fanout(integer, integer, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_match_fanout(integer, integer, bigint) TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname <> 'app_match_fanout'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.match_fanout = ''''', r.fn);
  END LOOP;
END $$;
