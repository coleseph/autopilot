-- T-702 (executor identity, design Q1): worker slots. Expand only.
-- A worker task leases a small slot number per role and runs DBOS under the executor id of that slot,
-- so a replacement task takes over its predecessor's workflows through DBOS's own start-up recovery
-- and a slot nobody takes again is recovered by a surviving task's sweep. The table holds role names,
-- slot numbers, task tokens and timings only (no user data), so it has no RLS: the worker role has no
-- privilege on it at all, and the five functions below (SECURITY DEFINER, owned by the migrator, which
-- owns the table) are the whole interface. Each one checks the caller holds system scope
-- `worker_slots` and no user. A lease is a fence: renew, release and sweep finish only change the row
-- whose lease_id they hold, so a stale holder's late call changes nothing. A slot is taken over only
-- 10 seconds after its lease ran out; a holder stops itself 20 seconds before that (the worker's own
-- clock, from before it sent the renewal), so two tasks never run one executor id.
CREATE TABLE "worker_slots" (
	"role" text NOT NULL,
	"slot" integer NOT NULL,
	"holder" text,
	"lease_id" uuid,
	"lease_until" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"swept_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "worker_slots_pk" PRIMARY KEY ("role", "slot"),
	CONSTRAINT "worker_slots_role_token" CHECK ("worker_slots"."role" ~ '^[a-z]{1,16}$'),
	CONSTRAINT "worker_slots_slot_range" CHECK ("worker_slots"."slot" BETWEEN 0 AND 63),
	CONSTRAINT "worker_slots_holder_token" CHECK ("worker_slots"."holder" IS NULL OR "worker_slots"."holder" ~ '^[A-Za-z0-9_.:-]{1,128}$')
);
--> statement-breakpoint
CREATE TRIGGER "worker_slots_set_updated_at" BEFORE UPDATE ON "worker_slots" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
REVOKE ALL ON "worker_slots" FROM PUBLIC;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "worker_slots" TO autopilot_migrator;--> statement-breakpoint
COMMENT ON TABLE "worker_slots" IS 'owner=system item=T-702';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."role" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."slot" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."holder" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."lease_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."lease_until" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."last_seen_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."swept_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "worker_slots"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint

-- Takes the lowest free slot below p_max: never used, released, or whose lease ended more than 10
-- seconds ago. One row, or none when every slot is held (the caller waits and tries again).
CREATE FUNCTION app_worker_slot_acquire(p_role text, p_holder text, p_max integer, p_lease_seconds integer)
  RETURNS TABLE (o_slot integer, o_lease_id uuid, o_lease_until timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.enrich_demand = ''
AS $$
DECLARE
  s integer;
  v_id uuid;
  v_until timestamptz;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'worker_slots' THEN
    RAISE EXCEPTION 'worker slots need system scope worker_slots and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_role IS NULL OR p_role !~ '^[a-z]{1,16}$' OR p_holder IS NULL OR p_holder !~ '^[A-Za-z0-9_.:-]{1,128}$' THEN
    RAISE EXCEPTION 'role and holder must be tokens' USING ERRCODE = 'check_violation';
  END IF;
  IF p_max IS NULL OR p_max < 1 OR p_max > 64 OR p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'slots between 1 and 64, lease between 10 and 600 seconds' USING ERRCODE = 'check_violation';
  END IF;
  FOR s IN 0 .. p_max - 1 LOOP
    v_id := gen_random_uuid();
    INSERT INTO worker_slots AS w ("role", "slot", "holder", "lease_id", "lease_until", "last_seen_at")
    VALUES (p_role, s, p_holder, v_id, now() + make_interval(secs => p_lease_seconds), now())
    ON CONFLICT ("role", "slot") DO UPDATE
      SET "holder" = excluded."holder", "lease_id" = excluded."lease_id",
          "lease_until" = excluded."lease_until", "last_seen_at" = now()
      WHERE w."holder" IS NULL OR w."lease_until" + interval '10 seconds' <= now()
    RETURNING w."lease_until" INTO v_until;
    IF FOUND THEN
      RETURN QUERY SELECT s, v_id, v_until;
      RETURN;
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint

-- Extends a held lease. NULL when the lease is not held any more (another lease id, released, or ended).
CREATE FUNCTION app_worker_slot_renew(p_role text, p_slot integer, p_lease_id uuid, p_lease_seconds integer)
  RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.enrich_demand = ''
AS $$
DECLARE
  v_until timestamptz;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'worker_slots' THEN
    RAISE EXCEPTION 'worker slots need system scope worker_slots and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'lease between 10 and 600 seconds' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE worker_slots w
     SET "lease_until" = now() + make_interval(secs => p_lease_seconds), "last_seen_at" = now()
   WHERE w."role" = p_role AND w."slot" = p_slot AND w."lease_id" = p_lease_id
     AND w."holder" IS NOT NULL AND w."lease_until" > now()
  RETURNING w."lease_until" INTO v_until;
  RETURN v_until;
END $$;
--> statement-breakpoint

-- Gives a slot back at once (after the engine has stopped). False when the lease was not held.
CREATE FUNCTION app_worker_slot_release(p_role text, p_slot integer, p_lease_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.enrich_demand = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'worker_slots' THEN
    RAISE EXCEPTION 'worker slots need system scope worker_slots and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE worker_slots w
     SET "holder" = NULL, "lease_id" = NULL, "lease_until" = now(), "last_seen_at" = now()
   WHERE w."role" = p_role AND w."slot" = p_slot AND w."lease_id" = p_lease_id AND w."holder" IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END $$;
--> statement-breakpoint

-- Takes the lease of one orphaned slot so its workflows can be recovered: not held (released, or the
-- lease ended more than 10 seconds ago), quiet for a whole lease length, and not already swept since
-- it was last used. Lowest slot first; slots another sweeper is claiming are skipped. One row or none.
CREATE FUNCTION app_worker_slot_sweep_claim(p_role text, p_holder text, p_lease_seconds integer)
  RETURNS TABLE (o_slot integer, o_lease_id uuid, o_lease_until timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.enrich_demand = ''
AS $$
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'worker_slots' THEN
    RAISE EXCEPTION 'worker slots need system scope worker_slots and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_role IS NULL OR p_role !~ '^[a-z]{1,16}$' OR p_holder IS NULL OR p_holder !~ '^[A-Za-z0-9_.:-]{1,128}$' THEN
    RAISE EXCEPTION 'role and holder must be tokens' USING ERRCODE = 'check_violation';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'lease between 10 and 600 seconds' USING ERRCODE = 'check_violation';
  END IF;
  RETURN QUERY
  WITH pick AS (
    SELECT w."slot" FROM worker_slots w
     WHERE w."role" = p_role
       AND (w."holder" IS NULL OR w."lease_until" + interval '10 seconds' <= now())
       AND w."last_seen_at" + make_interval(secs => p_lease_seconds) <= now()
       AND (w."swept_at" IS NULL OR w."swept_at" < w."last_seen_at")
     ORDER BY w."slot"
     LIMIT 1
     FOR UPDATE SKIP LOCKED
  )
  UPDATE worker_slots w
     SET "holder" = p_holder, "lease_id" = gen_random_uuid(),
         "lease_until" = now() + make_interval(secs => p_lease_seconds), "last_seen_at" = now()
    FROM pick
   WHERE w."role" = p_role AND w."slot" = pick."slot"
  RETURNING w."slot", w."lease_id", w."lease_until";
END $$;
--> statement-breakpoint

-- Ends a sweep: the slot is recorded as swept and given back. False when the lease was lost.
CREATE FUNCTION app_worker_slot_sweep_finish(p_role text, p_slot integer, p_lease_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.enrich_demand = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'worker_slots' THEN
    RAISE EXCEPTION 'worker slots need system scope worker_slots and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE worker_slots w
     SET "holder" = NULL, "lease_id" = NULL, "lease_until" = now(), "swept_at" = now()
   WHERE w."role" = p_role AND w."slot" = p_slot AND w."lease_id" = p_lease_id AND w."holder" IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END $$;
--> statement-breakpoint

ALTER FUNCTION app_worker_slot_acquire(text, text, integer, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_worker_slot_renew(text, integer, uuid, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_worker_slot_release(text, integer, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_worker_slot_sweep_claim(text, text, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_worker_slot_sweep_finish(text, integer, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_worker_slot_acquire(text, text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_worker_slot_renew(text, integer, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_worker_slot_release(text, integer, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_worker_slot_sweep_claim(text, text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_worker_slot_sweep_finish(text, integer, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_acquire(text, text, integer, integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_renew(text, integer, uuid, integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_release(text, integer, uuid) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_sweep_claim(text, text, integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_sweep_finish(text, integer, uuid) TO autopilot_worker;
--> statement-breakpoint
SELECT app_breakglass_cover();
