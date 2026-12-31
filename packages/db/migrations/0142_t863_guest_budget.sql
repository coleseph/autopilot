-- T-863 part 2 (docs/design/T-863.md D6 and D7). Expand only.
-- The model budget of visitors without an account. All their calls count against one reserved route
-- name, guest_all, in the T-712 tables; three definer functions write that name themselves:
--   llm_budget_reserve_guest(worst, limit), llm_budget_settle_guest(id, actual), llm_budget_release_guest(id)
-- They need the system scope llm_guest and no user, and only autopilot_api_system may call them. The
-- two cores (last changed in 0070) refuse the name outside that scope and every other name inside it.
-- The ledger row of a visitor's call carries no user, and is written under the same scope.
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
CREATE OR REPLACE FUNCTION app_llm_budget_close_core(p_user uuid, p_id uuid, p_actual bigint)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_route text;
  v_day date;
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
   RETURNING r."route", r."day" INTO v_route, v_day;
  IF NOT FOUND THEN
    SELECT r."state" INTO v_state FROM "llm_reservations" r
     WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user AND (r."route" = 'guest_all') = v_guest;
    RETURN v_state IS NOT NULL
       AND v_state = CASE WHEN p_actual IS NULL THEN 'released' ELSE 'settled' END;
  END IF;
  IF p_actual IS NOT NULL AND p_actual > 0 THEN
    UPDATE "llm_spend_days" SET "spent_micros" = "spent_micros" + p_actual
     WHERE "route" = v_route AND "user_id" IS NULL AND "day" = v_day;
    IF p_user IS NOT NULL THEN
      UPDATE "llm_spend_days" SET "spent_micros" = "spent_micros" + p_actual
       WHERE "user_id" = p_user AND "route" IS NULL AND "day" = v_day;
    END IF;
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_reserve_guest(p_worst bigint, p_limit bigint)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
  SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = ''
  SET app.email_fingerprint = '' SET app.audit_export = '' SET app.account_flags = ''
  SET app.posting_clear = '' SET app.push_token_claim = '' SET app.employer_user_id = ''
  SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_guest' THEN
    RAISE EXCEPTION 'the visitor budget needs system scope llm_guest and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core(NULL, 'guest_all', p_worst, NULL, p_limit, 900, false);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_settle_guest(p_id uuid, p_actual bigint)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
  SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = ''
  SET app.email_fingerprint = '' SET app.audit_export = '' SET app.account_flags = ''
  SET app.posting_clear = '' SET app.push_token_claim = '' SET app.employer_user_id = ''
  SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
AS $$
DECLARE v_ok boolean;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_guest' THEN
    RAISE EXCEPTION 'the visitor budget needs system scope llm_guest and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_actual IS NULL THEN
    RAISE EXCEPTION 'actual cost required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  v_ok := app_llm_budget_close_core(NULL, p_id, p_actual);
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_ok;
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_release_guest(p_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
  SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = ''
  SET app.email_fingerprint = '' SET app.audit_export = '' SET app.account_flags = ''
  SET app.posting_clear = '' SET app.push_token_claim = '' SET app.employer_user_id = ''
  SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
AS $$
DECLARE v_ok boolean;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_guest' THEN
    RAISE EXCEPTION 'the visitor budget needs system scope llm_guest and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  v_ok := app_llm_budget_close_core(NULL, p_id, NULL);
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_ok;
END $$;
--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve_guest(bigint, bigint) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve_guest(bigint, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve_guest(bigint, bigint) TO autopilot_api_system;
--> statement-breakpoint
ALTER FUNCTION llm_budget_settle_guest(uuid, bigint) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_settle_guest(uuid, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_settle_guest(uuid, bigint) TO autopilot_api_system;
--> statement-breakpoint
ALTER FUNCTION llm_budget_release_guest(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_release_guest(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_release_guest(uuid) TO autopilot_api_system;
--> statement-breakpoint
CREATE POLICY "llm_calls_guest_insert" ON "llm_calls" FOR INSERT TO autopilot_api_system
  WITH CHECK ("user_id" IS NULL AND app_current_system_scope() = 'llm_guest');
--> statement-breakpoint
CREATE POLICY "audit_events_api_guest_insert" ON "audit_events" FOR INSERT TO autopilot_api_system
  WITH CHECK ("user_id" IS NULL AND app_current_system_scope() = 'llm_guest');
