-- T-980 part 2 (docs/design/T-980.md D4, D5). Expand only; no table changes.
--
-- llm_active_users(): how many different people had model spend in the last seven UTC days, as one
-- number, so route limits can follow the number of active users. It reads only the counters of
-- llm_spend_days (a user row exists only for a person who made a call), opens the budget gate for that
-- one read, pins every other gate, writes nothing and returns no user id.
--
-- llm_budget_remaining_v2(route, route_limit, pot_limit): what a shared route may still claim today:
-- the smaller of what the route has left and what the background pot has left (pot_limit NULL: the
-- route alone, as llm_budget_remaining). Same scope rule as v1: system scope llm_ledger_shared, no user.
CREATE FUNCTION llm_active_users()
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.llm_budget = ''
AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_n integer;
BEGIN
  PERFORM set_config('app.llm_budget', 'on', true);
  SELECT count(DISTINCT s."user_id")::integer INTO v_n FROM "llm_spend_days" s
   WHERE s."user_id" IS NOT NULL AND s."route" IS NULL AND s."day" > v_day - 7
     AND (s."spent_micros" > 0 OR s."background_micros" > 0);
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_n;
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_remaining_v2(p_route text, p_route_limit bigint, p_pot_limit bigint)
  RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.llm_budget = ''
AS $$
#variable_conflict use_column
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_route_left bigint;
  v_pot_spent bigint;
  v_pot_open bigint;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_pot_limit IS NOT NULL AND (p_pot_limit < 0 OR p_pot_limit > 1000000000) THEN
    RAISE EXCEPTION 'pot limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  -- The route half is the v1 function's answer; it checks the route name and limit itself.
  v_route_left := llm_budget_remaining(p_route, p_route_limit);
  IF p_pot_limit IS NULL THEN
    RETURN v_route_left;
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  SELECT coalesce(sum(s."spent_micros"), 0) INTO v_pot_spent FROM "llm_spend_days" s
   WHERE s."route" = 'pot_background' AND s."user_id" IS NULL AND s."day" = v_day;
  SELECT coalesce(sum(r."worst_micros"), 0) INTO v_pot_open FROM "llm_reservations" r
   WHERE r."pot" = 'background' AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now();
  PERFORM set_config('app.llm_budget', '', true);
  RETURN least(v_route_left, greatest(p_pot_limit - v_pot_spent - v_pot_open, 0));
END $$;
--> statement-breakpoint
ALTER FUNCTION llm_active_users() OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_remaining_v2(text, bigint, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_active_users() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_remaining_v2(text, bigint, bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_active_users() TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_remaining_v2(text, bigint, bigint) TO autopilot_worker;--> statement-breakpoint
-- W3 (review of part 1): the v1 core refuses the pot names too. Only this check is new; the rest is the body of
-- 0143_t863_guest_budget. It is an invoker function called by the definers, so it carries no settings.
CREATE OR REPLACE FUNCTION app_llm_budget_reserve_core(p_user uuid, p_route text, p_worst bigint,
                                            p_user_limit bigint, p_route_limit bigint,
                                            p_hold_seconds integer, p_batch boolean)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  -- The UTC day the hold is taken on. A hold reserved before midnight and settled after it is
  -- charged to the earlier day (close_core uses the reservation's own day); accepted (T-712).
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_route_spent bigint;
  v_route_open bigint;
  v_user_spent bigint := 0;
  v_user_open bigint := 0;
  v_id uuid;
  v_open_batches integer;
  v_cap bigint;
  v_hold integer;
BEGIN
  IF p_route IS NULL OR p_route !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' THEN
    RAISE EXCEPTION 'bad route name' USING ERRCODE = 'check_violation';
  END IF;
  -- T-980: the two pot names belong to the v2 functions, which write them; no caller names them as a route.
  IF p_route IN ('pot_people', 'pot_background') THEN
    RAISE EXCEPTION 'the route names pot_people and pot_background are reserved' USING ERRCODE = 'check_violation';
  END IF;
  -- T-863: the visitors' pot has its own name, which only the visitors' scope may use, and that
  -- scope may use no other. So a visitor's call and a user's call never read or lock the same row.
  IF (p_route = 'guest_all') IS DISTINCT FROM (coalesce(app_current_system_scope(), '') = 'llm_guest') THEN
    RAISE EXCEPTION 'the route guest_all and the scope llm_guest belong together' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Bounds: one call's worst case at most $20; a user at most $10 and a route at most $1000 a day.
  IF p_batch AND p_user IS NOT NULL THEN
    RAISE EXCEPTION 'a batch hold is shared and has no user' USING ERRCODE = 'check_violation';
  END IF;
  -- A batch hold may be as large as the route's whole day (a batch is one hold for up to 2,000
  -- items); a single call stays capped at 20 dollars.
  v_cap := CASE WHEN p_batch THEN 1000000000 ELSE 20000000 END;
  IF p_worst IS NULL OR p_worst < 0 OR p_worst > v_cap THEN
    RAISE EXCEPTION 'worst-case cost out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_route_limit IS NULL OR p_route_limit < 0 OR p_route_limit > 1000000000 THEN
    RAISE EXCEPTION 'route limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_user IS NOT NULL AND (p_user_limit IS NULL OR p_user_limit < 0 OR p_user_limit > 10000000) THEN
    RAISE EXCEPTION 'user limit out of range' USING ERRCODE = 'check_violation';
  END IF;

  -- A batch hold lasts p_hold_seconds, clamped to 15 minutes at least and 26 hours at most.
  v_hold := least(greatest(coalesce(p_hold_seconds, 900), 900), 93600);
  IF NOT p_batch THEN v_hold := 900; END IF;
  -- Batch holds are serialised per route, so the cap below cannot be raced past (also across UTC midnight).
  IF p_batch THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('llm_batch:' || p_route, 0));
  END IF;
  -- Lock order is always route, then user, so two calls can never wait on each other in a cycle.
  INSERT INTO "llm_spend_days" ("route", "day") VALUES (p_route, v_day)
    ON CONFLICT ("route", "day") WHERE user_id IS NULL DO NOTHING;
  SELECT s."spent_micros" INTO v_route_spent FROM "llm_spend_days" s
   WHERE s."route" = p_route AND s."user_id" IS NULL AND s."day" = v_day FOR UPDATE;
  IF p_user IS NOT NULL THEN
    INSERT INTO "llm_spend_days" ("user_id", "day") VALUES (p_user, v_day)
      ON CONFLICT ("user_id", "day") WHERE route IS NULL DO NOTHING;
    SELECT s."spent_micros" INTO v_user_spent FROM "llm_spend_days" s
     WHERE s."user_id" = p_user AND s."route" IS NULL AND s."day" = v_day FOR UPDATE;
    SELECT coalesce(sum(r."worst_micros"), 0) INTO v_user_open FROM "llm_reservations" r
     WHERE r."user_id" = p_user AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now();
  END IF;
  SELECT coalesce(sum(r."worst_micros"), 0) INTO v_route_open FROM "llm_reservations" r
   WHERE r."route" = p_route AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now();

  IF p_batch THEN
    SELECT count(*) INTO v_open_batches FROM "llm_reservations" r
     WHERE r."route" = p_route AND r."batch" AND r."state" = 'open' AND r."expires_at" > now();
    -- At most 2 open batch holds per route, so batches can never take the headroom the sync path needs.
    IF v_open_batches >= 2 THEN
      RETURN QUERY SELECT NULL::uuid, 'batches'::text;
      RETURN;
    END IF;
  END IF;
  IF p_user IS NOT NULL AND v_user_spent + v_user_open + p_worst > p_user_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'user'::text;
    RETURN;
  END IF;
  IF v_route_spent + v_route_open + p_worst > p_route_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'route'::text;
    RETURN;
  END IF;
  INSERT INTO "llm_reservations" ("user_id", "route", "day", "worst_micros", "expires_at", "batch")
    VALUES (p_user, p_route, v_day, p_worst, now() + make_interval(secs => v_hold), p_batch)
    RETURNING "id" INTO v_id;

  -- Occasional pruning keeps both tables small without a job: budgets only need today.
  IF random() < 0.02 THEN
    DELETE FROM "llm_reservations" WHERE "created_at" < now() - interval '2 days';
    DELETE FROM "llm_spend_days" WHERE "day" < v_day - 35;
  END IF;
  RETURN QUERY SELECT v_id, NULL::text;
END $$;
--> statement-breakpoint
-- Every definer function pins every gate; take the names from llm_budget_remaining, a sibling that runs
-- under a scope and pins them all (not every app.* setting: some functions pin app.system_scope).
DO $$
DECLARE g text; f text;
BEGIN
  FOR g IN
    SELECT split_part(c, '=', 1)
      FROM pg_proc p, unnest(p.proconfig) c
     WHERE p.oid = 'llm_budget_remaining(text, bigint)'::regprocedure AND c ~ '^app\.[a-z_]+=$'
  LOOP
    FOREACH f IN ARRAY ARRAY['llm_active_users()', 'llm_budget_remaining_v2(text, bigint, bigint)'] LOOP
      EXECUTE format('ALTER FUNCTION %s SET %s = ''''', f, g);
    END LOOP;
  END LOOP;
END $$;
