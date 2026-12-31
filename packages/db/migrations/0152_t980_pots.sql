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
