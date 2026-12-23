-- T-717 part 2b: (1) the public unsubscribe redeem runs in the API's subjectless system
-- transaction (scope notification_unsubscribe, role autopilot_worker, like the recipient opt-out),
-- so notify_unsubscribe is executable by that role and no longer by the user-session role. The
-- function is unchanged: it still resolves the token inside itself and always answers true.
-- (2) Soft bounces are counted once per SES message: a queue redelivery after the commit must not
-- count the same bounce twice, or three redeliveries would suppress a working address.
REVOKE EXECUTE ON FUNCTION notify_unsubscribe(bytea, text) FROM autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_unsubscribe(bytea, text) TO autopilot_worker;--> statement-breakpoint
ALTER TABLE "email_soft_bounces" ADD COLUMN "message_hash" "bytea";--> statement-breakpoint
CREATE UNIQUE INDEX "email_soft_bounces_message_key" ON "email_soft_bounces" USING btree ("address_hash","message_hash") WHERE "email_soft_bounces"."message_hash" IS NOT NULL;--> statement-breakpoint
COMMENT ON COLUMN "email_soft_bounces"."message_hash" IS 'class=S1 flags=H';--> statement-breakpoint
-- Expand/contract: the two-argument form from 0055 stays, unchanged and still callable, so a worker
-- running the previous build keeps working while this rolls out. A later contract migration drops it
-- once no deployed code calls it. The new form takes the SES message id hash.
CREATE FUNCTION notify_soft_bounce(p_hash bytea, p_message bytea, p_key_version integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = ''
AS $$
DECLARE v_count integer; v_n integer := 0;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'notification_suppress' THEN
    RAISE EXCEPTION 'suppression needs system scope notification_suppress and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hash IS NULL OR octet_length(p_hash) <> 32 OR p_message IS NULL OR octet_length(p_message) <> 32
     OR p_key_version IS NULL OR p_key_version < 1 THEN
    RAISE EXCEPTION 'bad soft bounce' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  DELETE FROM "email_soft_bounces" WHERE "created_at" < now() - interval '7 days';
  INSERT INTO "email_soft_bounces" ("address_hash", "message_hash", "key_version")
    VALUES (p_hash, p_message, p_key_version)
    ON CONFLICT ("address_hash", "message_hash") WHERE "message_hash" IS NOT NULL DO NOTHING;
  SELECT count(*) INTO v_count FROM "email_soft_bounces"
   WHERE "address_hash" = p_hash AND "created_at" >= now() - interval '7 days';
  IF v_count >= 3 THEN
    INSERT INTO "email_suppressions" ("address_hash", "reason", "key_version")
      VALUES (p_hash, 'soft_bounce_repeat', p_key_version)
      ON CONFLICT ("address_hash") DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 1 THEN
      INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
        VALUES (NULL, 'system', 'notify.suppressed', 'email_suppression', NULL, 'soft_bounce_repeat', NULL);
    END IF;
  END IF;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN v_n = 1;
END $$;
--> statement-breakpoint
ALTER FUNCTION notify_soft_bounce(bytea, bytea, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_soft_bounce(bytea, bytea, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_soft_bounce(bytea, bytea, integer) TO autopilot_worker;
