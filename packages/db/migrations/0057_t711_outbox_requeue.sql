-- T-711 part 3b: dead outbox rows can be listed and requeued from the support console (admin role only).
-- The console holds only the autopilot_support login, so both actions are definer functions. They see and
-- change outbox rows only while the new gate app.outbox_admin is on, which every other definer function pins
-- to '' (loop at the end). The list shows ids, topic, attempts and the error code: never the payload or the
-- user. A requeue writes `support.outbox.requeue` into the owning user's audit log (actor support:<staff>,
-- reason support_ticket) and wakes listening workers.
CREATE POLICY "outbox_admin" ON "outbox" FOR ALL TO autopilot_migrator
  USING (current_setting('app.outbox_admin', true) = 'on')
  WITH CHECK (current_setting('app.outbox_admin', true) = 'on');
--> statement-breakpoint
GRANT SELECT ("id", "topic", "attempts", "last_error_code", "status", "user_id", "updated_at"),
  UPDATE ("status", "attempts", "available_at", "lease_id", "updated_at") ON "outbox" TO autopilot_migrator;
--> statement-breakpoint
ALTER POLICY "audit_events_support_insert" ON "audit_events"
  WITH CHECK ("user_id" IS NOT NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.data.view', 'support.sessions.revoke', 'support.billing.allow_card', 'breakglass.use',
                     'support.outbox.requeue'));
--> statement-breakpoint
CREATE FUNCTION app_outbox_admin_staff() RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
BEGIN
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
   WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" = 'admin';
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'an active admin is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_staff;
END $$;
--> statement-breakpoint
CREATE FUNCTION support_outbox_dead(p_limit integer)
  RETURNS TABLE (id uuid, topic text, attempts integer, last_error_code text, dead_since timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'limit must be 1..200' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app_outbox_admin_staff();
  PERFORM set_config('app.outbox_admin', 'on', true);
  RETURN QUERY
    SELECT o."id", o."topic", o."attempts", o."last_error_code", o."updated_at"
      FROM "outbox" o WHERE o."status" = 'dead'
     ORDER BY o."updated_at" DESC, o."id" LIMIT p_limit;
  PERFORM set_config('app.outbox_admin', '', true);
END $$;
--> statement-breakpoint
CREATE FUNCTION support_outbox_requeue(p_id uuid, p_ticket text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = ''
AS $$
DECLARE
  v_staff uuid;
  v_user uuid;
BEGIN
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  v_staff := app_outbox_admin_staff();
  PERFORM set_config('app.outbox_admin', 'on', true);
  -- A fresh budget, due now, unclaimed. last_error_code stays as the history of why it died.
  UPDATE "outbox" SET "status" = 'pending', "attempts" = 0, "available_at" = now(), "lease_id" = NULL,
         "updated_at" = now()
   WHERE "id" = p_id AND "status" = 'dead'
  RETURNING "user_id" INTO v_user;
  PERFORM set_config('app.outbox_admin', '', true);
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (v_user, 'support:' || v_staff::text, 'support.outbox.requeue', 'outbox', p_id::text,
            'support_ticket', nullif(current_setting('app.trace_id', true), ''));
  PERFORM pg_notify('outbox_ready', '');
  RETURN true;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_outbox_admin_staff() OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_outbox_dead(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION support_outbox_requeue(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_outbox_admin_staff() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION support_outbox_dead(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION support_outbox_requeue(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_outbox_dead(integer) TO autopilot_support;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_outbox_requeue(uuid, text) TO autopilot_support;
--> statement-breakpoint
-- Every definer function pins the new gate (and app.notify_lookup and app.files_sweep, from 0055 and
-- 0056, for the functions above), as the catalog test requires. The two support_outbox_*
-- functions too: they open it with set_config inside, and the pin closes it on exit whatever happens.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.outbox_admin = ''''', r.fn);
    EXECUTE format('ALTER FUNCTION %s SET app.notify_lookup = ''''', r.fn);
    EXECUTE format('ALTER FUNCTION %s SET app.files_sweep = ''''', r.fn);
  END LOOP;
END $$;
