-- T-713 part 3 (docs/design/T-713.md section 5 and 10): the batch path's database side. Expand only.
--
-- 1. llm_reservations.batch marks a batch hold. A batch takes ONE shared hold for its whole worst
--    case (up to 2,000 items), lasting up to 26 hours instead of 15 minutes. Only the new
--    llm_budget_reserve_shared(route, worst, limit, hold_seconds) overload takes a duration; it
--    clamps it to 15 minutes .. 26 hours, takes the route's batch lock, and refuses a third open
--    batch hold on the route (denied 'batches'). The per-user reserve keeps its fixed 15 minutes
--    and accepts no duration. The reservation prune (2 days) stays above 26 hours.
-- 2. A batch hold's worst case and settled actual may reach the route day (1000 dollars cap), not the
--    20 dollar single-call bound; close_core reads the reservation's own flag for that.
-- 3. llm_batches records each submitted batch: provider id, hold id, group id (the batches submitted
--    together for one set of jobs, one per route, which are collected together), item count and state. It
--    holds no request body and nothing about a user. Worker access is the new system scope
--    enrich_batch only (plus the 30-day retention purge); the app role has no grant.
-- 4. jobs.enrich_batch_id marks jobs whose enrichment is in flight in a batch, so the next run
--    does not send them again; it is cleared when the batch is collected or expires.
ALTER TABLE "llm_reservations" ADD COLUMN "batch" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
COMMENT ON COLUMN "llm_reservations"."batch" IS 'class=S0 flags=';
--> statement-breakpoint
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
  v_open_batches integer;
  v_cap bigint;
  v_hold integer;
BEGIN
  IF p_route IS NULL OR p_route !~ '^[A-Za-z][A-Za-z0-9_]{0,63}$' THEN
    RAISE EXCEPTION 'bad route name' USING ERRCODE = 'check_violation';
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
-- The old five-argument core becomes a wrapper: 15-minute hold, not a batch.
CREATE OR REPLACE FUNCTION app_llm_budget_reserve_core(p_user uuid, p_route text, p_worst bigint,
                                            p_user_limit bigint, p_route_limit bigint)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core(p_user, p_route, p_worst, p_user_limit, p_route_limit, 900, false);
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
BEGIN
  SELECT r."batch" INTO v_batch FROM "llm_reservations" r
   WHERE r."id" = p_id AND r."user_id" IS NOT DISTINCT FROM p_user;
  v_cap := CASE WHEN coalesce(v_batch, false) THEN 1000000000 ELSE 20000000 END;
  IF p_actual IS NOT NULL AND (p_actual < 0 OR p_actual > v_cap) THEN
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
CREATE FUNCTION llm_budget_reserve_shared(p_route text, p_worst bigint, p_route_limit bigint, p_hold_seconds integer)
  RETURNS TABLE (reservation_id uuid, denied text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = '' SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'llm_ledger_shared' THEN
    RAISE EXCEPTION 'a shared budget needs system scope llm_ledger_shared and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hold_seconds IS NULL THEN
    RAISE EXCEPTION 'a batch hold needs a duration' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.llm_budget', 'on', true);
  RETURN QUERY SELECT * FROM app_llm_budget_reserve_core(NULL, p_route, p_worst, NULL, p_route_limit, p_hold_seconds, true);
  PERFORM set_config('app.llm_budget', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_llm_budget_reserve_core(uuid, text, bigint, bigint, bigint, integer, boolean) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION llm_budget_reserve_shared(text, bigint, bigint, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_llm_budget_reserve_core(uuid, text, bigint, bigint, bigint, integer, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION llm_budget_reserve_shared(text, bigint, bigint, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve_shared(text, bigint, bigint, integer) TO autopilot_worker;
--> statement-breakpoint
CREATE TABLE "llm_batches" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"route" text NOT NULL,
	"provider_batch_id" text NOT NULL,
	"reservation_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"item_count" integer NOT NULL,
	"state" text DEFAULT 'submitted' NOT NULL,
	"collected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_batches_state_ck" CHECK ("llm_batches"."state" IN ('submitted', 'collected', 'expired')),
	CONSTRAINT "llm_batches_items_ck" CHECK ("llm_batches"."item_count" BETWEEN 1 AND 2000),
	CONSTRAINT "llm_batches_route_ck" CHECK ("llm_batches"."route" ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
	CONSTRAINT "llm_batches_provider_id_ck" CHECK ("llm_batches"."provider_batch_id" ~ '^[A-Za-z0-9_-]{1,128}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "llm_batches_provider_key" ON "llm_batches" USING btree ("provider_batch_id");
--> statement-breakpoint
CREATE INDEX "llm_batches_group_idx" ON "llm_batches" USING btree ("group_id");
--> statement-breakpoint
CREATE INDEX "llm_batches_open_idx" ON "llm_batches" USING btree ("route", "created_at") WHERE state = 'submitted';
--> statement-breakpoint
CREATE TRIGGER "llm_batches_set_updated_at" BEFORE UPDATE ON "llm_batches" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "llm_batches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "llm_batches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "llm_batches_enrich_batch" ON "llm_batches" FOR ALL TO autopilot_worker
  USING (app_current_system_scope() = 'enrich_batch')
  WITH CHECK (app_current_system_scope() = 'enrich_batch');
--> statement-breakpoint
CREATE POLICY "llm_batches_retention_select" ON "llm_batches" FOR SELECT TO autopilot_worker
  USING (app_current_system_scope() = 'retention_purge' AND ("llm_batches"."created_at" < now() - interval '30 days'));
--> statement-breakpoint
CREATE POLICY "llm_batches_retention_delete" ON "llm_batches" FOR DELETE TO autopilot_worker
  USING (app_current_system_scope() = 'retention_purge' AND ("llm_batches"."created_at" < now() - interval '30 days'));
--> statement-breakpoint
GRANT SELECT, INSERT ON "llm_batches" TO autopilot_worker;
--> statement-breakpoint
GRANT UPDATE ("state", "collected_at", "updated_at") ON "llm_batches" TO autopilot_worker;
--> statement-breakpoint
GRANT DELETE ON "llm_batches" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "llm_batches" IS 'owner=system item=T-713';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."route" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."provider_batch_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."reservation_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."group_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."item_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."state" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."collected_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "llm_batches"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "enrich_batch_id" uuid;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_enrich_batch_id_llm_batches_id_fk" FOREIGN KEY ("enrich_batch_id") REFERENCES "public"."llm_batches"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "jobs_enrich_batch_idx" ON "jobs" USING btree ("enrich_batch_id") WHERE enrich_batch_id is not null;
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enrich_batch_id" IS 'class=S0 flags=';
--> statement-breakpoint
GRANT SELECT ("enrich_batch_id") ON "jobs" TO autopilot_analytics;
