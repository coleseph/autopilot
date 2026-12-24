-- T-728 finding on T-705 section 5: an edit waiting for the next hour's bucket held back the
-- separate cycle allowance, so a job enriched in that hour was not matched until the hour rolled
-- over (onboarding: create a profile, confirm imported facts, then the first jobs arrive). Same
-- signature, owner and grants (CREATE OR REPLACE keeps them); the SET list pins every definer
-- gate on main. Edits stay at one run per profile per hour, cycles likewise.
CREATE OR REPLACE FUNCTION app_match_fanout(p_batch integer, p_inactive_days integer, p_user_limit_micros bigint)
  RETURNS TABLE (enqueued integer, skipped_inactive integer, skipped_budget integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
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
    -- One candidate row per allowance: an outstanding edit (preferred) and a cycle for newly
    -- enriched jobs. A profile whose edit key is taken this hour falls through to its cycle, so a
    -- waiting edit never holds back this hour's cycle allowance (T-728). The cycle run matches the
    -- current profile, so it serves the waiting edit too.
    SELECT s."id", s."user_id", s."last_matched_at", 'edit' AS kind, 0 AS pref
      FROM state s
     WHERE s."match_requested_at" > coalesce(s."last_matched_at", '-infinity')
       AND (s."match_requested_at" > coalesce(s."match_enqueued_at", '-infinity') OR NOT s.pending)
    UNION ALL
    SELECT s."id", s."user_id", s."last_matched_at", 'cycle' AS kind, 1 AS pref
      FROM state s
     WHERE NOT s.pending AND EXISTS (
             SELECT 1 FROM "profile_titles" pt JOIN "jobs" j ON j."title_id" = pt."title_id"
              WHERE pt."profile_id" = s."id" AND j."closed_at" IS NULL AND j."enrich_status" = 'done'
                AND j."enriched_at" > coalesce(s."last_matched_at", '-infinity'))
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
    -- A candidate whose key for this hour already exists waits for the next hour's bucket; it is
    -- left out here so it never fills a batch. At most one row per profile, edit first.
    SELECT x.* FROM (
      SELECT DISTINCT ON (c."id") c.* FROM classified c
       WHERE c.active AND NOT c.over_budget
         AND NOT EXISTS (SELECT 1 FROM "outbox" o WHERE o."idempotency_key" = c.key)
       ORDER BY c."id", c.pref
    ) x
     ORDER BY x."last_matched_at" NULLS FIRST, x."id"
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
  -- A profile can have two candidate rows; skips count profiles, not rows.
  SELECT (SELECT count(*) FROM stamped)::integer,
         (count(DISTINCT c."id") FILTER (WHERE NOT c.active))::integer,
         (count(DISTINCT c."id") FILTER (WHERE c.active AND c.over_budget))::integer
    INTO v_enqueued, v_inactive, v_budget
    FROM classified c;
  PERFORM set_config('app.llm_budget', '', true);
  PERFORM set_config('app.match_fanout', '', true);
  RETURN QUERY SELECT v_enqueued, v_inactive, v_budget;
END $$;
