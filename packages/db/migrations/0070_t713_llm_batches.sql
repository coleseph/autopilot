-- T-713 part 3 (docs/design/T-713.md sections 5, 8, 10). Expand only.
-- 1. Batch holds: llm_reservations.batch, and a reserve core that takes a hold duration. Only the
--    shared 4-argument llm_budget_reserve_shared takes one (clamped to 26 h inside); it always marks the
--    hold a batch hold and refuses a third open batch hold on a route. The per-user reserve and the
--    3-argument shared reserve keep their fixed 15 minutes. Closing matches state = 'open' whatever
--    expires_at says, so a batch collected after its hold expired still settles (pinned by a test).
-- 2. llm_batches: one row per submitted provider batch (system table, no user data, no app grants).
--    It stores the provider batch id and the public job ids of the items, never a request body.
--    Reached only through the three llm_batch_* definer functions under system scope llm_batch_run.
ALTER TABLE "llm_reservations" ADD COLUMN "batch" boolean DEFAULT false NOT NULL;--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."batch" IS 'class=S0 flags=';--> statement-breakpoint
CREATE TABLE "llm_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "route" text NOT NULL,
  "provider_batch_id" text NOT NULL,
  "item_keys" text[] NOT NULL,
  "reservation_id" uuid NOT NULL,
  "state" text DEFAULT 'open' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "llm_batches_state_ck" CHECK ("state" IN ('open', 'collected', 'expired', 'failed')),
  CONSTRAINT "llm_batches_items_ck" CHECK (cardinality("item_keys") BETWEEN 1 AND 2000),
  CONSTRAINT "llm_batches_route_ck" CHECK ("route" ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
  CONSTRAINT "llm_batches_provider_id_ck" CHECK ("provider_batch_id" ~ '^[A-Za-z0-9_-]{1,128}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX "llm_batches_provider_id_idx" ON "llm_batches" ("provider_batch_id");--> statement-breakpoint
CREATE INDEX "llm_batches_open_idx" ON "llm_batches" ("route", "created_at") WHERE "state" = 'open';--> statement-breakpoint
CREATE TRIGGER "llm_batches_set_updated_at" BEFORE UPDATE ON "llm_batches" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "llm_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_batches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The definer functions' owner only, and only while a budget function has its gate open.
CREATE POLICY "llm_batches_gate" ON "llm_batches" FOR ALL TO autopilot_migrator
  USING (current_setting('app.llm_budget', true) = 'on')
  WITH CHECK (current_setting('app.llm_budget', true) = 'on');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "llm_batches" TO autopilot_migrator;--> statement-breakpoint
-- Retention purge (30 days), the same shape as llm_response_cache.
CREATE POLICY "llm_batches_retention_select" ON "llm_batches" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("llm_batches"."created_at" < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "llm_batches_retention_delete" ON "llm_batches" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("llm_batches"."created_at" < now() - interval '30 days'));--> statement-breakpoint
GRANT SELECT, DELETE ON "llm_batches" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "llm_batches" IS 'owner=system item=T-713';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."route" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."provider_batch_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."item_keys" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."reservation_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."state" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
-- The reserve core with a hold duration and a batch marker. The 5-argument core stays as a thin wrapper.
CREATE FUNCTION app_llm_budget_reserve_core(p_user uuid, p_route text, p_worst bigint,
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
  v_hold integer;
  v_batches bigint;
BEGIN
  IF p_route IS NULL OR p_route !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' THEN
    RAISE EXCEPTION 'bad route name' USING ERRCODE = 'check_violation';
  END IF;
  -- Bounds: one call's worst case at most $20 (a batch hold, $50); a user at most $10 and a route at most $1000 a day.
  IF p_worst IS NULL OR p_worst < 0 OR p_worst > (CASE WHEN p_batch THEN 50000000 ELSE 20000000 END) THEN
    RAISE EXCEPTION 'worst-case cost out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_route_limit IS NULL OR p_route_limit < 0 OR p_route_limit > 1000000000 THEN
    RAISE EXCEPTION 'route limit out of range' USING ERRCODE = 'check_violation';
  END IF;
  IF p_user IS NOT NULL AND p_batch THEN
    RAISE EXCEPTION 'a batch hold is shared' USING ERRCODE = 'check_violation';
  END IF;
  -- A hold lasts 60 s to 26 h; 15 minutes unless the caller says otherwise.
  v_hold := least(greatest(coalesce(p_hold_seconds, 900), 60), 93600);
  IF p_user IS NOT NULL AND (p_user_limit IS NULL OR p_user_limit < 0 OR p_user_limit > 10000000) THEN
    RAISE EXCEPTION 'user limit out of range' USING ERRCODE = 'check_violation';
  END IF;

  -- Lock order is always route, then user, so two calls can never wait on each other in a cycle.
  INSERT INTO "llm_spend_days" ("route", "day") VALUES (p_route, v_day)
    ON CONFLICT ("route", "day") WHERE user_id IS NULL DO NOTHING;
  SELECT s."spent_micros" INTO v_route_spent FROM "llm_spend_days" s
   WHERE s."route" = p_route AND s."user_id" IS NULL AND s."day" = v_day FOR UPDATE;
  -- At most 2 open batch holds per route. The route row is locked, so two submits cannot both pass.
  IF p_batch THEN
    SELECT count(*) INTO v_batches FROM "llm_reservations" r
     WHERE r."route" = p_route AND r."batch" AND r."state" = 'open' AND r."expires_at" > now();
    IF v_batches >= 2 THEN
      RETURN QUERY SELECT NULL::uuid, 'batches'::text;
      RETURN;
    END IF;
  END IF;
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
  INSERT INTO "llm_reservations" ("user_id", "route", "day", "worst_micros", "expires_at", "batch")
    VALUES (p_user, p_route, v_day, p_worst, now() + make_interval(secs => v_hold), p_batch)
    RETURNING "id" INTO v_id;

  -- Occasional pruning keeps both tables small without a job: budgets only need today.
  IF random() < 0.02 THEN
    -- Above the 26 h hold limit, so an open batch hold is never pruned.
    DELETE FROM "llm_reservations" WHERE "created_at" < now() - interval '2 days';
    DELETE FROM "llm_spend_days" WHERE "day" < v_day - 35;
  END IF;
  RETURN QUERY SELECT v_id, NULL::text;
END $$;
--> statement-breakpoint
-- The 5-argument core: unchanged behaviour (15 minutes, not a batch).
CREATE OR REPLACE FUNCTION app_llm_budget_reserve_core(p_user uuid, p_route text, p_worst bigint,
                                                       p_user_limit bigint, p_route_limit bigint)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE sql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT * FROM app_llm_budget_reserve_core(p_user, p_route, p_worst, p_user_limit, p_route_limit, 900, false);
$$;
--> statement-breakpoint
-- Settled cost of a batch can exceed the single-call bound; the reservation itself was capped at reserve.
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
BEGIN
  IF p_actual IS NOT NULL AND (p_actual < 0 OR p_actual > 50000000) THEN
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
-- The batch reserve: shared and user-less only. Always a batch hold; the duration is clamped to 26 h in the core.
CREATE FUNCTION llm_budget_reserve_shared(p_route text, p_worst bigint, p_route_limit bigint, p_hold_seconds integer)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core(NULL, p_route, p_worst, NULL, p_route_limit, p_hold_seconds, true);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
-- Records a submitted batch. The hold must be an open batch hold of the same route.
CREATE FUNCTION llm_batch_create(p_route text, p_provider_batch_id text, p_item_keys text[], p_reservation_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
AS $$
DECLARE v_id uuid;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_batch_run' THEN
    RAISE EXCEPTION 'a batch record needs system scope llm_batch_run and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  IF NOT EXISTS (SELECT 1 FROM "llm_reservations" r
                  WHERE r."id" = p_reservation_id AND r."route" = p_route AND r."batch"
                    AND r."user_id" IS NULL AND r."state" = 'open') THEN
    RAISE EXCEPTION 'no open batch hold for this route' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "llm_batches" ("route", "provider_batch_id", "item_keys", "reservation_id")
    VALUES (p_route, p_provider_batch_id, p_item_keys, p_reservation_id)
    RETURNING "id" INTO v_id;
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_id;
END $$;
--> statement-breakpoint
-- The open batches of a route, oldest first (at most 10; the hold cap keeps it at 2).
CREATE FUNCTION llm_batch_open(p_route text)
  RETURNS TABLE (id uuid, provider_batch_id text, item_keys text[], reservation_id uuid, created_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_batch_run' THEN
    RAISE EXCEPTION 'a batch record needs system scope llm_batch_run and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT b."id", b."provider_batch_id", b."item_keys", b."reservation_id", b."created_at"
    FROM "llm_batches" b WHERE b."route" = p_route AND b."state" = 'open'
    ORDER BY b."created_at", b."id" LIMIT 10;
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
-- Moves an open batch to collected, expired or failed. True when this call moved it or it is already there.
CREATE FUNCTION llm_batch_mark(p_id uuid, p_state text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
AS $$
DECLARE v_state text;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_batch_run' THEN
    RAISE EXCEPTION 'a batch record needs system scope llm_batch_run and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('collected', 'expired', 'failed') THEN
    RAISE EXCEPTION 'state must be collected, expired or failed' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  UPDATE "llm_batches" SET "state" = p_state WHERE "id" = p_id AND "state" = 'open';
  IF FOUND THEN
    PERFORM set_config('app.llm_budget', '', true);
    RETURN true;
  END IF;
  SELECT b."state" INTO v_state FROM "llm_batches" b WHERE b."id" = p_id;
  PERFORM set_config('app.llm_budget', '', true);
  RETURN v_state IS NOT DISTINCT FROM p_state;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_llm_budget_reserve_core(uuid, text, bigint, bigint, bigint, integer, boolean) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve_shared(text, bigint, bigint, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_batch_create(text, text, text[], uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_batch_open(text) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION llm_batch_mark(uuid, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_llm_budget_reserve_core(uuid, text, bigint, bigint, bigint, integer, boolean) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve_shared(text, bigint, bigint, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_batch_create(text, text, text[], uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_batch_open(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_batch_mark(uuid, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve_shared(text, bigint, bigint, integer) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_batch_create(text, text, text[], uuid) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_batch_open(text) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_batch_mark(uuid, text) TO autopilot_worker;--> statement-breakpoint
SELECT app_breakglass_cover();
