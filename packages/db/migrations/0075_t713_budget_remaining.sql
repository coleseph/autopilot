-- T-713 part 4 (docs/design/T-713.md section 6). Expand only.
-- llm_budget_remaining(route, route_limit): what is left of a shared route's budget today, in
-- micro-dollars, after settled spend and every open unexpired hold. It returns one integer and
-- nothing else, so the enrichment pass can size its claim before it takes a hold (pacing). It needs
-- system scope llm_ledger_shared and no user, like every shared budget function, opens the budget
-- gate (GUC app.llm_budget) for one read, and pins all other gates. It writes nothing.
CREATE FUNCTION llm_budget_remaining(p_route text, p_route_limit bigint)
  RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = '' SET app.ops_metrics = ''
AS $$
#variable_conflict use_column
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  v_spent bigint;
  v_open bigint;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_route IS NULL OR p_route !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' THEN
    RAISE EXCEPTION 'bad route name' USING ERRCODE = 'check_violation';
  END IF;
  IF p_route_limit IS NULL OR p_route_limit < 0 OR p_route_limit > 1000000000 THEN
    RAISE EXCEPTION 'route limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  SELECT coalesce(sum(s."spent_micros"), 0) INTO v_spent FROM "llm_spend_days" s
   WHERE s."route" = p_route AND s."user_id" IS NULL AND s."day" = v_day;
  SELECT coalesce(sum(r."worst_micros"), 0) INTO v_open FROM "llm_reservations" r
   WHERE r."route" = p_route AND r."day" = v_day AND r."state" = 'open' AND r."expires_at" > now();
  PERFORM set_config('app.llm_budget', '', true);
  RETURN greatest(p_route_limit - v_spent - v_open, 0);
END $$;
--> statement-breakpoint
ALTER FUNCTION llm_budget_remaining(text, bigint) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_remaining(text, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_remaining(text, bigint) TO autopilot_worker;
