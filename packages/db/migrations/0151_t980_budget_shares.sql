ALTER TABLE "llm_reservations" ADD COLUMN "share" text DEFAULT 'people' NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_reservations" ADD COLUMN "pot" text;--> statement-breakpoint
ALTER TABLE "llm_spend_days" ADD COLUMN "background_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_reservations" ADD CONSTRAINT "llm_reservations_share_ck" CHECK ("llm_reservations"."share" IN ('people', 'background'));--> statement-breakpoint
ALTER TABLE "llm_reservations" ADD CONSTRAINT "llm_reservations_pot_ck" CHECK ("llm_reservations"."pot" IS NULL OR "llm_reservations"."pot" IN ('people', 'background'));--> statement-breakpoint
ALTER TABLE "llm_spend_days" ADD CONSTRAINT "llm_spend_days_background_ck" CHECK ("llm_spend_days"."background_micros" >= 0);
--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."background_micros" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."share" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."pot" IS 'class=S0 flags=';--> statement-breakpoint
-- T-980 part 1 (docs/design/T-980.md D3, D4). Expand only: the v1 functions stay for processes that
-- still run during a deploy; they count as share 'people' with no pot (the column defaults).
--
-- A hold now has a share ('people': someone waits for the result; 'background': match scoring, email
-- reading, postings) and optionally a pot of the same name. A user's row keeps spent_micros for the
-- people share and background_micros for the other. Pot rows live in llm_spend_days under the
-- reserved route names pot_people and pot_background (v2 refuses them as a route, and guest_all, which
-- belongs to the visitors' own functions of 0143_t863_guest_budget). Lock order is pot,
-- route, user, in reserve and in settle. settle and release read share and pot from the hold itself,
-- so a hold is always closed against the counters it was taken from, whichever process closes it.
-- p_pot_limit NULL means no pot yet (part 1 passes NULL; part 2 makes it required).
CREATE FUNCTION app_llm_budget_reserve_core_v2(p_user uuid, p_route text, p_worst bigint,
                                               p_user_limit bigint, p_route_limit bigint,
                                               p_share text, p_pot_limit bigint,
                                               p_hold_seconds integer, p_batch boolean)
  RETURNS TABLE (reservation_id uuid, denied text, route_permille integer, pot_permille integer)
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_pot text;
  v_pot_spent bigint := 0;
  v_pot_open bigint := 0;
  v_route_spent bigint;
  v_route_open bigint;
  v_user_spent bigint := 0;
  v_user_open bigint := 0;
  v_id uuid;
  v_open_batches integer;
  v_cap bigint;
  v_hold integer;
  v_route_pm integer;
  v_pot_pm integer;
BEGIN
  IF p_route IS NULL OR p_route !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' OR p_route IN ('pot_people', 'pot_background', 'guest_all') THEN
    RAISE EXCEPTION 'bad route name' USING ERRCODE = 'check_violation';
  END IF;
  IF p_share IS NULL OR p_share NOT IN ('people', 'background') THEN
    RAISE EXCEPTION 'bad share' USING ERRCODE = 'check_violation';
  END IF;
  IF p_batch AND p_user IS NOT NULL THEN
    RAISE EXCEPTION 'a batch hold is shared and has no user' USING ERRCODE = 'check_violation';
  END IF;
  v_cap := CASE WHEN p_batch THEN 1000000000 ELSE 20000000 END;
  IF p_worst IS NULL OR p_worst < 0 OR p_worst > v_cap THEN
    RAISE EXCEPTION 'worst-case cost out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_route_limit IS NULL OR p_route_limit < 0 OR p_route_limit > 1000000000 THEN
    RAISE EXCEPTION 'route limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_pot_limit IS NOT NULL AND (p_pot_limit < 0 OR p_pot_limit > 1000000000) THEN
    RAISE EXCEPTION 'pot limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_user IS NOT NULL AND (p_user_limit IS NULL OR p_user_limit < 0 OR p_user_limit > 10000000) THEN
    RAISE EXCEPTION 'user limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  v_hold := least(greatest(coalesce(p_hold_seconds, 900), 900), 93600);
  IF NOT p_batch THEN v_hold := 900; END IF;
  v_pot := CASE WHEN p_pot_limit IS NULL THEN NULL ELSE p_share END;
  IF p_batch THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('llm_batch:' || p_route, 0));
  END IF;
  -- Lock order: pot, route, user.
  IF v_pot IS NOT NULL THEN
    INSERT INTO "llm_spend_days" ("route", "day") VALUES ('pot_' || v_pot, v_day)
      ON CONFLICT ("route", "day") WHERE user_id IS NULL DO NOTHING;
    SELECT s."spent_micros" INTO v_pot_spent FROM "llm_spend_days" s
     WHERE s."route" = 'pot_' || v_pot AND s."user_id" IS NULL AND s."day" = v_day FOR UPDATE;
    SELECT coalesce(sum(r."worst_micros"), 0) INTO v_pot_open FROM "llm_reservations" r
     WHERE r."pot" = v_pot AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now();
  END IF;
  INSERT INTO "llm_spend_days" ("route", "day") VALUES (p_route, v_day)
    ON CONFLICT ("route", "day") WHERE user_id IS NULL DO NOTHING;
  SELECT s."spent_micros" INTO v_route_spent FROM "llm_spend_days" s
   WHERE s."route" = p_route AND s."user_id" IS NULL AND s."day" = v_day FOR UPDATE;
  IF p_user IS NOT NULL THEN
    INSERT INTO "llm_spend_days" ("user_id", "day") VALUES (p_user, v_day)
      ON CONFLICT ("user_id", "day") WHERE route IS NULL DO NOTHING;
    SELECT CASE WHEN p_share = 'people' THEN s."spent_micros" ELSE s."background_micros" END
      INTO v_user_spent FROM "llm_spend_days" s
     WHERE s."user_id" = p_user AND s."route" IS NULL AND s."day" = v_day FOR UPDATE;
    SELECT coalesce(sum(r."worst_micros"), 0) INTO v_user_open FROM "llm_reservations" r
     WHERE r."user_id" = p_user AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now()
       AND r."share" = p_share;
  END IF;
  SELECT coalesce(sum(r."worst_micros"), 0) INTO v_route_open FROM "llm_reservations" r
   WHERE r."route" = p_route AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now();

  IF p_batch THEN
    SELECT count(*) INTO v_open_batches FROM "llm_reservations" r
     WHERE r."route" = p_route AND r."batch" AND r."state" = 'open' AND r."expires_at" > now();
    IF v_open_batches >= 2 THEN
      RETURN QUERY SELECT NULL::uuid, 'batches'::text, NULL::integer, NULL::integer;
      RETURN;
    END IF;
  END IF;
  IF p_user IS NOT NULL AND v_user_spent + v_user_open + p_worst > p_user_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'user'::text, NULL::integer, NULL::integer;
    RETURN;
  END IF;
  IF v_route_spent + v_route_open + p_worst > p_route_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'route'::text, NULL::integer, NULL::integer;
    RETURN;
  END IF;
  IF v_pot IS NOT NULL AND v_pot_spent + v_pot_open + p_worst > p_pot_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'pot'::text, NULL::integer, NULL::integer;
    RETURN;
  END IF;
  INSERT INTO "llm_reservations" ("user_id", "route", "day", "worst_micros", "expires_at", "batch", "share", "pot")
    VALUES (p_user, p_route, v_day, p_worst, now() + make_interval(secs => v_hold), p_batch, p_share, v_pot)
    RETURNING "id" INTO v_id;
  -- How full the route and the pot are with this hold counted (T-980 D6), in permille, at most 1000.
  v_route_pm := CASE WHEN p_route_limit = 0 THEN 1000
    ELSE least(1000, ((v_route_spent + v_route_open + p_worst) * 1000 / p_route_limit))::integer END;
  v_pot_pm := CASE WHEN v_pot IS NULL THEN NULL WHEN p_pot_limit = 0 THEN 1000
    ELSE least(1000, ((v_pot_spent + v_pot_open + p_worst) * 1000 / p_pot_limit))::integer END;
  IF random() < 0.02 THEN
    DELETE FROM "llm_reservations" WHERE "created_at" < now() - interval '2 days';
    DELETE FROM "llm_spend_days" WHERE "day" < v_day - 35;
  END IF;
  RETURN QUERY SELECT v_id, NULL::text, v_route_pm, v_pot_pm;
END $$;
--> statement-breakpoint
-- Closes a hold against the counters it was taken from: its share on the user's row, its route, its pot.
CREATE OR REPLACE FUNCTION app_llm_budget_close_core(p_user uuid, p_id uuid, p_actual bigint)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_route text;
  v_day date;
  v_share text;
  v_pot text;
  v_state text;
  v_batch boolean;
  v_cap bigint;
  -- T-863: a visitor's hold is closed under the visitors' scope, and nothing else is.
  v_guest boolean := coalesce(app_current_system_scope(), '') = 'llm_guest';
BEGIN
  SELECT r."batch" INTO v_batch FROM "llm_reservations" r
   WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user AND (r."route" = 'guest_all') = v_guest;
  v_cap := CASE WHEN coalesce(v_batch, false) THEN 1000000000 ELSE 20000000 END;
  IF p_actual IS NOT NULL AND (p_actual < 0 OR p_actual > v_cap) THEN
    RAISE EXCEPTION 'actual cost out of range' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "llm_reservations" r
     SET "state" = CASE WHEN p_actual IS NULL THEN 'released' ELSE 'settled' END,
         "actual_micros" = p_actual
   WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user AND (r."route" = 'guest_all') = v_guest AND r."state" = 'open'
   RETURNING r."route", r."day", r."share", r."pot" INTO v_route, v_day, v_share, v_pot;
  IF NOT FOUND THEN
    SELECT r."state" INTO v_state FROM "llm_reservations" r
     WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user AND (r."route" = 'guest_all') = v_guest;
    RETURN v_state IS NOT NULL
       AND v_state = CASE WHEN p_actual IS NULL THEN 'released' ELSE 'settled' END;
  END IF;
  IF p_actual IS NOT NULL AND p_actual > 0 THEN
    IF v_pot IS NOT NULL THEN
      UPDATE "llm_spend_days" SET "spent_micros" = "spent_micros" + p_actual
       WHERE "route" = 'pot_' || v_pot AND "user_id" IS NULL AND "day" = v_day;
    END IF;
    UPDATE "llm_spend_days" SET "spent_micros" = "spent_micros" + p_actual
     WHERE "route" = v_route AND "user_id" IS NULL AND "day" = v_day;
    IF p_user IS NOT NULL THEN
      UPDATE "llm_spend_days"
         SET "spent_micros" = "spent_micros" + CASE WHEN v_share = 'people' THEN p_actual ELSE 0 END,
             "background_micros" = "background_micros" + CASE WHEN v_share = 'background' THEN p_actual ELSE 0 END
       WHERE "user_id" = p_user AND "route" IS NULL AND "day" = v_day;
    END IF;
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_reserve_v2(p_route text, p_worst bigint, p_user_limit bigint, p_route_limit bigint,
                                      p_share text, p_pot_limit bigint)
  RETURNS TABLE (reservation_id uuid, denied text, route_permille integer, pot_permille integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.llm_budget = ''
AS $$
DECLARE v_user uuid := app_current_user_id();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a user budget needs a user transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core_v2(v_user, p_route, p_worst, p_user_limit,
    p_route_limit, p_share, p_pot_limit, NULL, false);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
-- Shared, user-less calls spend the background share and pot. A NULL duration is one ordinary call
-- (15 minutes); a number is a batch hold (T-713 part 3).
CREATE FUNCTION llm_budget_reserve_shared_v2(p_route text, p_worst bigint, p_route_limit bigint,
                                             p_pot_limit bigint, p_hold_seconds integer)
  RETURNS TABLE (reservation_id uuid, denied text, route_permille integer, pot_permille integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.llm_budget = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core_v2(NULL, p_route, p_worst, NULL, p_route_limit,
    'background', p_pot_limit, p_hold_seconds, p_hold_seconds IS NOT NULL);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_llm_budget_reserve_core_v2(uuid, text, bigint, bigint, bigint, text, bigint, integer, boolean) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve_v2(text, bigint, bigint, bigint, text, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve_shared_v2(text, bigint, bigint, bigint, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_llm_budget_reserve_core_v2(uuid, text, bigint, bigint, bigint, text, bigint, integer, boolean) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve_v2(text, bigint, bigint, bigint, text, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve_shared_v2(text, bigint, bigint, bigint, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve_v2(text, bigint, bigint, bigint, text, bigint) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve_shared_v2(text, bigint, bigint, bigint, integer) TO autopilot_worker;--> statement-breakpoint
-- The match fan-out compares the background share (T-980 D3). A new function, not a changed one: a
-- process from before the deploy still calls app_match_fanout, which compares spent_micros, and the
-- compat suite runs the old tests against this schema. Same body as 0080 otherwise.
CREATE FUNCTION app_match_fanout_v2(p_batch integer, p_inactive_days integer, p_user_limit_micros bigint)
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
                      AND b."background_micros" >= p_user_limit_micros) AS over_budget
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

--> statement-breakpoint
ALTER FUNCTION app_match_fanout_v2(integer, integer, bigint) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_match_fanout_v2(integer, integer, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_match_fanout_v2(integer, integer, bigint) TO autopilot_worker;
--> statement-breakpoint
-- Every definer function pins every gate (definer-gates test). The two new functions and the
-- replaced fan-out take the gate names from llm_budget_remaining, a sibling that runs under a scope and pins them all.
DO $$
DECLARE g text; f text;
BEGIN
  FOR g IN
    SELECT split_part(c, '=', 1)
      FROM pg_proc p, unnest(p.proconfig) c
     WHERE p.oid = 'llm_budget_remaining(text, bigint)'::regprocedure AND c ~ '^app\.[a-z_]+=$'
  LOOP
    FOREACH f IN ARRAY ARRAY[
      'llm_budget_reserve_v2(text, bigint, bigint, bigint, text, bigint)',
      'llm_budget_reserve_shared_v2(text, bigint, bigint, bigint, integer)',
      'app_match_fanout_v2(integer, integer, bigint)'] LOOP
      EXECUTE format('ALTER FUNCTION %s SET %s = ''''', f, g);
    END LOOP;
  END LOOP;
END $$;
