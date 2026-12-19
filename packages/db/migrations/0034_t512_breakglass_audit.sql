-- T-512 part 2c-2: staff audit for break-glass. The request and the approval are two different people's acts,
-- and the issue of credentials is a third event, so each gets a row in staff_audit_events. Only an active staff
-- member with a registered security key can record one; approval needs an admin. The state of a request lives
-- in the breakglass broker's table, not here: this function only writes the audit row.
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_ck";
--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_ck" CHECK ("action" in ('staff.sign_in', 'staff.sign_in_failed', 'staff.create', 'staff.disable', 'staff.enrol.issue', 'staff.key.enroll', 'staff.key.clone_suspected', 'staff.session.revoke_all', 'breakglass.request', 'breakglass.approve', 'breakglass.issue'));
--> statement-breakpoint
CREATE FUNCTION staff_breakglass_record(p_actor uuid, p_action text, p_detail text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  IF p_action NOT IN ('breakglass.request', 'breakglass.approve', 'breakglass.issue') THEN
    RAISE EXCEPTION 'action not allowed here' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL
       AND (p_action <> 'breakglass.approve' OR s."role" = 'admin')
       AND EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)
  ) THEN
    RAISE EXCEPTION 'an active staff member with a security key is required (admin to approve)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app_staff_audit(p_actor, p_action, p_detail);
END
$$;
--> statement-breakpoint
ALTER FUNCTION staff_breakglass_record(uuid, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_breakglass_record(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_breakglass_record(uuid, text, text) TO autopilot_support;
