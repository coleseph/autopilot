-- T-712 part 2 (audit F-12a, F-12b): atomic model budgets, shared route spend and a shared
-- response cache. Expand only.
--
-- llm_spend_days and llm_reservations are reached only through SECURITY DEFINER functions:
--   llm_budget_reserve(route, worst, user_limit, route_limit)   app, worker: the caller's user
--   llm_budget_reserve_shared(route, worst, route_limit)        worker, scope llm_ledger_shared
--   llm_budget_settle / llm_budget_release (and *_shared)        close a reservation the caller owns
-- A reservation locks the day's route row and then the user's row, counts settled spend plus every
-- unexpired open reservation, and inserts a new open reservation only when the worst case still
-- fits both limits, so concurrent calls can never overshoot a cap together. The user is never a
-- parameter: it is app_current_user_id() (set by withUserTx), and the shared variants require no
-- user plus the llm_ledger_shared system scope and are granted to the worker only. Amounts and
-- limits are bounded inside the functions. The tables have no grants for the app or worker roles;
-- their policies are for the migrator (the functions' owner) and open only while the gate GUC
-- app.llm_budget is on, which every other definer function pins to '' (loop at the end).
CREATE TABLE "llm_spend_days" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid,
	"route" text,
	"day" date NOT NULL,
	"spent_micros" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_spend_days_scope_ck" CHECK (num_nonnulls("llm_spend_days"."user_id", "llm_spend_days"."route") = 1),
	CONSTRAINT "llm_spend_days_spent_ck" CHECK ("llm_spend_days"."spent_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "llm_reservations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid,
	"route" text NOT NULL,
	"day" date NOT NULL,
	"worst_micros" bigint NOT NULL,
	"actual_micros" bigint,
	"state" text DEFAULT 'open' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_reservations_state_ck" CHECK ("llm_reservations"."state" IN ('open', 'settled', 'released')),
	CONSTRAINT "llm_reservations_micros_ck" CHECK ("llm_reservations"."worst_micros" >= 0 AND ("llm_reservations"."actual_micros" IS NULL OR "llm_reservations"."actual_micros" >= 0))
);
--> statement-breakpoint
CREATE TABLE "llm_response_cache" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"cache_key" text NOT NULL,
	"route" text NOT NULL,
	"value" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_response_cache_key_ck" CHECK ("llm_response_cache"."cache_key" ~ '^shared:[0-9a-f]{24}$')
);
--> statement-breakpoint
ALTER TABLE "llm_spend_days" ADD CONSTRAINT "llm_spend_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_reservations" ADD CONSTRAINT "llm_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_spend_days_user_day_key" ON "llm_spend_days" USING btree ("user_id","day") WHERE route IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_spend_days_route_day_key" ON "llm_spend_days" USING btree ("route","day") WHERE user_id IS NULL;--> statement-breakpoint
CREATE INDEX "llm_reservations_route_open_idx" ON "llm_reservations" USING btree ("route","day") WHERE state = 'open';--> statement-breakpoint
CREATE INDEX "llm_reservations_user_open_idx" ON "llm_reservations" USING btree ("user_id","day") WHERE state = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "llm_response_cache_key" ON "llm_response_cache" USING btree ("cache_key");--> statement-breakpoint
CREATE TRIGGER "llm_spend_days_set_updated_at" BEFORE UPDATE ON "llm_spend_days" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "llm_reservations_set_updated_at" BEFORE UPDATE ON "llm_reservations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "llm_response_cache_set_updated_at" BEFORE UPDATE ON "llm_response_cache" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "llm_spend_days" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_spend_days" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_reservations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_reservations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_response_cache" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_response_cache" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Budget tables: the definer functions' owner only, and only while a budget function runs.
CREATE POLICY "llm_spend_days_budget_gate" ON "llm_spend_days" FOR ALL TO autopilot_migrator
  USING (current_setting('app.llm_budget', true) = 'on')
  WITH CHECK (current_setting('app.llm_budget', true) = 'on');--> statement-breakpoint
CREATE POLICY "llm_reservations_budget_gate" ON "llm_reservations" FOR ALL TO autopilot_migrator
  USING (current_setting('app.llm_budget', true) = 'on')
  WITH CHECK (current_setting('app.llm_budget', true) = 'on');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "llm_spend_days" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "llm_reservations" TO autopilot_migrator;--> statement-breakpoint
-- The shared cache holds all-S0 job enrichment output; every user's calls may read and write it.
CREATE POLICY "llm_response_cache_shared" ON "llm_response_cache" FOR ALL TO autopilot_app, autopilot_worker
  USING ("cache_key" LIKE 'shared:%') WITH CHECK ("cache_key" LIKE 'shared:%');--> statement-breakpoint
CREATE POLICY "llm_response_cache_retention_select" ON "llm_response_cache" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("llm_response_cache"."created_at" < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "llm_response_cache_retention_delete" ON "llm_response_cache" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("llm_response_cache"."created_at" < now() - interval '30 days'));--> statement-breakpoint
GRANT SELECT, INSERT ON "llm_response_cache" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("route", "value", "expires_at", "updated_at") ON "llm_response_cache" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT DELETE ON "llm_response_cache" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "llm_spend_days" IS 'owner=system item=T-712';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."day" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."spent_micros" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_spend_days"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "llm_reservations" IS 'owner=system item=T-712';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."day" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."worst_micros" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."actual_micros" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."state" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."expires_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "llm_response_cache" IS 'owner=system item=T-712';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."cache_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."value" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."expires_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_response_cache"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
-- The shared core: not SECURITY DEFINER and not executable by anyone but its owner, so it runs
-- only inside the definer wrappers below, with their gate open. p_user NULL means a shared call.
CREATE FUNCTION app_llm_budget_reserve_core(p_user uuid, p_route text, p_worst bigint,
                                            p_user_limit bigint, p_route_limit bigint)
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
BEGIN
  IF p_route IS NULL OR p_route !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' THEN
    RAISE EXCEPTION 'bad route name' USING ERRCODE = 'check_violation';
  END IF;
  -- Bounds: one call's worst case at most $20; a user at most $10 and a route at most $1000 a day.
  IF p_worst IS NULL OR p_worst < 0 OR p_worst > 20000000 THEN
    RAISE EXCEPTION 'worst-case cost out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_route_limit IS NULL OR p_route_limit < 0 OR p_route_limit > 1000000000 THEN
    RAISE EXCEPTION 'route limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_user IS NOT NULL AND (p_user_limit IS NULL OR p_user_limit < 0 OR p_user_limit > 10000000) THEN
    RAISE EXCEPTION 'user limit out of range' USING ERRCODE = 'check_violation';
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

  IF p_user IS NOT NULL AND v_user_spent + v_user_open + p_worst > p_user_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'user'::text;
    RETURN;
  END IF;
  IF v_route_spent + v_route_open + p_worst > p_route_limit THEN
    RETURN QUERY SELECT NULL::uuid, 'route'::text;
    RETURN;
  END IF;
  INSERT INTO "llm_reservations" ("user_id", "route", "day", "worst_micros", "expires_at")
    VALUES (p_user, p_route, v_day, p_worst, now() + interval '15 minutes')
    RETURNING "id" INTO v_id;

  -- Occasional pruning keeps both tables small without a job: budgets only need today.
  IF random() < 0.02 THEN
    DELETE FROM "llm_reservations" WHERE "created_at" < now() - interval '2 days';
    DELETE FROM "llm_spend_days" WHERE "day" < v_day - 35;
  END IF;
  RETURN QUERY SELECT v_id, NULL::text;
END $$;
--> statement-breakpoint
-- Settles (p_actual set) or releases (p_actual NULL) an open reservation owned by p_user (NULL:
-- a shared one). True when this call closed it or it was already closed the same way; false when
-- no such reservation of this owner exists. Settled spend is added to the day's route and user rows.
CREATE FUNCTION app_llm_budget_close_core(p_user uuid, p_id uuid, p_actual bigint)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_route text;
  v_day date;
  v_state text;
BEGIN
  IF p_actual IS NOT NULL AND (p_actual < 0 OR p_actual > 20000000) THEN
    RAISE EXCEPTION 'actual cost out of range' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "llm_reservations" r
     SET "state" = CASE WHEN p_actual IS NULL THEN 'released' ELSE 'settled' END,
         "actual_micros" = p_actual
   WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user AND r."state" = 'open'
   RETURNING r."route", r."day" INTO v_route, v_day;
  IF NOT FOUND THEN
    SELECT r."state" INTO v_state FROM "llm_reservations" r
     WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user;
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
CREATE FUNCTION llm_budget_reserve(p_route text, p_worst bigint, p_user_limit bigint, p_route_limit bigint)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE v_user uuid := app_current_user_id();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a user budget needs a user transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core(v_user, p_route, p_worst, p_user_limit, p_route_limit);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_reserve_shared(p_route text, p_worst bigint, p_route_limit bigint)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core(NULL, p_route, p_worst, NULL, p_route_limit);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_settle(p_id uuid, p_actual bigint)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE v_user uuid := app_current_user_id(); v_ok boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a user budget needs a user transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_actual IS NULL THEN
    RAISE EXCEPTION 'actual cost required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  v_ok := app_llm_budget_close_core(v_user, p_id, p_actual);
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_ok;
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_release(p_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE v_user uuid := app_current_user_id(); v_ok boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a user budget needs a user transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  v_ok := app_llm_budget_close_core(v_user, p_id, NULL);
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_ok;
END $$;
--> statement-breakpoint
CREATE FUNCTION llm_budget_settle_shared(p_id uuid, p_actual bigint)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE v_ok boolean;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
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
CREATE FUNCTION llm_budget_release_shared(p_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE v_ok boolean;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  v_ok := app_llm_budget_close_core(NULL, p_id, NULL);
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_ok;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_llm_budget_reserve_core(uuid, text, bigint, bigint, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION app_llm_budget_close_core(uuid, uuid, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve(text, bigint, bigint, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve_shared(text, bigint, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_settle(uuid, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_release(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_settle_shared(uuid, bigint) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_release_shared(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_llm_budget_reserve_core(uuid, text, bigint, bigint, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_llm_budget_close_core(uuid, uuid, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve(text, bigint, bigint, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve_shared(text, bigint, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_settle(uuid, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_release(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_settle_shared(uuid, bigint) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_release_shared(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve(text, bigint, bigint, bigint) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_settle(uuid, bigint) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_release(uuid) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve_shared(text, bigint, bigint) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_settle_shared(uuid, bigint) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_release_shared(uuid) TO autopilot_worker;--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname NOT LIKE 'llm_budget_%'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.llm_budget = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
SELECT app_breakglass_cover();
