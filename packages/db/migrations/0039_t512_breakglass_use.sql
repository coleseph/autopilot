-- T-512 part 2c-2c: tell users when break-glass access touched their data. The review job (scope
-- `breakglass_review`, no subject user) reads the session's pgaudit lines, finds the users they name, and calls
-- app_breakglass_record_use() once per user. The function is the only way this scope writes: no cross-user policy.
-- It records `breakglass.use` with actor `support:<requester>` and the incident id as the reason, in the user's own
-- audit log, which the Support access page already lists. One row per user and request (a re-run adds nothing).
CREATE UNIQUE INDEX "audit_events_breakglass_once" ON "audit_events" ("user_id", "target_id") WHERE "action" = 'breakglass.use';
--> statement-breakpoint
ALTER POLICY "audit_events_support_insert" ON "audit_events"
  WITH CHECK ("user_id" IS NOT NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.data.view', 'support.sessions.revoke', 'support.billing.allow_card', 'breakglass.use'));
--> statement-breakpoint
CREATE FUNCTION app_breakglass_record_use(p_user uuid, p_requester uuid, p_request uuid, p_incident text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE
  v_known boolean;
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'breakglass_review' THEN
    RAISE EXCEPTION 'breakglass_review scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_incident IS NULL OR p_incident !~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$' THEN
    RAISE EXCEPTION 'invalid incident id' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The requester must be a staff member (they may have left since); opened for this one read only.
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_known FROM "staff_users" s WHERE s."id" = p_requester;
  PERFORM set_config('app.support_check', '', true);
  IF v_known IS NOT TRUE THEN
    RAISE EXCEPTION 'unknown staff member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  BEGIN
    INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
      VALUES (p_user, 'support:' || p_requester::text, 'breakglass.use', 'breakglass_request', p_request::text, p_incident,
              nullif(current_setting('app.trace_id', true), ''));
  EXCEPTION
    WHEN unique_violation THEN RETURN false; -- already told for this request
    WHEN foreign_key_violation THEN RETURN false; -- a UUID in the log that is not a user (or a deleted account)
  END;
  RETURN true;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_breakglass_record_use(uuid, uuid, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_breakglass_record_use(uuid, uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_breakglass_record_use(uuid, uuid, uuid, text) TO autopilot_worker;
