-- T-716 part 4b (docs/design/T-716.md sections 4 and 11): the hourly sweep re-queues scans that
-- stalled. Expand only: one new definer function, one outbox insert policy and two column grants for
-- the migrator role, all behind the existing app.files_sweep gate.
--
-- A stalled scan is a `pending` file whose scan was requested over an hour ago and that is under the
-- attempts cap (5). The scan workflow counts every run in scan_attempts, so the new outbox key is
-- `files.scan:<fileId>:<attempts>`: one extra row per attempt number, and a repeat of the same
-- number is a no-op. Re-queuing also moves scan_requested_at forward, so a row is looked at once an
-- hour. The queued payload is ids only; the worker still checks the pinned version and the cap.
GRANT UPDATE ("scan_requested_at") ON "files" TO autopilot_migrator;
--> statement-breakpoint
GRANT INSERT ("user_id", "topic", "payload", "idempotency_key", "status") ON "outbox" TO autopilot_migrator;
--> statement-breakpoint
-- ON CONFLICT (idempotency_key) needs to read the key it infers; the column is the only one added.
GRANT SELECT ("idempotency_key") ON "outbox" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "outbox_files_sweep_insert" ON "outbox" FOR INSERT TO autopilot_migrator
  WITH CHECK (current_setting('app.files_sweep', true) = 'on'
              AND "topic" = 'files.scan' AND "status" = 'pending');
--> statement-breakpoint
-- INSERT ... ON CONFLICT also checks the SELECT policy against the proposed row, so the sweep gets the
-- same narrow window to read: pending files.scan rows, only while the gate is open.
CREATE POLICY "outbox_files_sweep_select" ON "outbox" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.files_sweep', true) = 'on'
         AND "topic" = 'files.scan' AND "status" = 'pending');
--> statement-breakpoint
CREATE FUNCTION app_files_sweep_requeue(p_limit integer)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.outbox_admin = ''
  SET app.files_sweep = ''
AS $$
DECLARE
  n integer := 0;
  c integer;
  r record;
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'files_sweep' THEN
    RAISE EXCEPTION 'files sweep requires system scope files_sweep' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'limit between 1 and 1000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.files_sweep', 'on', true);
  -- Row by row, without RETURNING: a RETURNING on the insert would need a SELECT policy on outbox.
  FOR r IN
    SELECT f."id", f."user_id", f."scan_attempts" FROM "files" f
     WHERE f."scan_status" = 'pending' AND f."scan_requested_at" < now() - interval '1 hour'
       AND f."scan_attempts" < 5
     ORDER BY f."scan_requested_at", f."id"
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE "files" SET "scan_requested_at" = now() WHERE "id" = r."id";
    INSERT INTO "outbox" ("user_id", "topic", "payload", "idempotency_key", "status")
    VALUES (r."user_id", 'files.scan',
            jsonb_build_object('fileId', r."id", 'userId', r."user_id"),
            'files.scan:' || r."id" || ':' || r."scan_attempts", 'pending')
    ON CONFLICT ("idempotency_key") DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
  END LOOP;
  PERFORM set_config('app.files_sweep', '', true);
  RETURN n;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_files_sweep_requeue(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_files_sweep_requeue(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_files_sweep_requeue(integer) TO autopilot_worker;
