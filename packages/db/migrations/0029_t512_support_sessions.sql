-- T-512 part 2b-3: session termination returns the provider user id, and staff admin actions need a registered key.
-- Revokes a user's sessions in one audited step. Needs no grant (V7.4.5): it reveals nothing about the user's data,
-- and it protects the user. Audits first, revokes extension pairings, then returns the identity provider's user id
-- so apps/admin can end the provider sessions. Support gates are opened one at a time and closed before returning.
CREATE FUNCTION support_revoke_sessions_target(p_user uuid, p_reason text) RETURNS TABLE (revoked integer, provider_user_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' AS $$
#variable_conflict use_column
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_ok boolean;
  v_count integer;
  v_provider text;
BEGIN
  IF p_reason NOT IN ('user_request', 'suspected_compromise', 'abuse') THEN
    RAISE EXCEPTION 'unknown revoke reason' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.support_check', 'on', true);
  SELECT true INTO v_ok FROM "staff_users" s
    WHERE s."id" = v_staff AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
  PERFORM set_config('app.support_check', '', true);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (p_user, 'support:' || v_staff::text, 'support.sessions.revoke', 'user', p_user::text, p_reason,
            nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.support_user', p_user::text, true);
  PERFORM set_config('app.support_scope', 'sessions', true);
  UPDATE "extension_pairings" SET "revoked_at" = now() WHERE "user_id" = p_user AND "revoked_at" IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.support_scope', 'account', true);
  SELECT u."workos_user_id" INTO v_provider FROM "users" u WHERE u."id" = p_user;
  PERFORM app_support_close();
  RETURN QUERY SELECT v_count, v_provider;
END $$;
--> statement-breakpoint
ALTER FUNCTION support_revoke_sessions_target(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION support_revoke_sessions_target(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_revoke_sessions_target(uuid, text) TO autopilot_support;
--> statement-breakpoint
-- An admin who has no active security key cannot create or enrol staff. The first admins are bootstrapped by hand
-- (docs/runbooks/admin-staging.md) and register a key before any other admin action.
CREATE OR REPLACE FUNCTION staff_create(p_actor uuid, p_subject text, p_email text, p_role text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = p_actor AND k."revoked_at" IS NULL) THEN
    RAISE EXCEPTION 'a registered security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_role NOT IN ('support', 'admin') OR p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 200
     OR p_email !~ '^[^@\s]+@[^@\s]+$' THEN
    RAISE EXCEPTION 'invalid staff details' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "staff_users" ("auth_subject", "email", "role") VALUES (p_subject, p_email, p_role) RETURNING "id" INTO v_id;
  PERFORM app_staff_audit(p_actor, 'staff.create', 'role=' || p_role || ' target=' || v_id::text);
  RETURN v_id;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION staff_enrol_issue(p_actor uuid, p_target uuid, p_code_hash text, p_ttl_minutes integer) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_exp timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = p_actor AND k."revoked_at" IS NULL) THEN
    RAISE EXCEPTION 'a registered security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_actor = p_target THEN
    RAISE EXCEPTION 'another admin must enrol you' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_ttl_minutes NOT BETWEEN 5 AND 1440 OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid enrolment' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_target AND s."disabled_at" IS NULL) THEN
    RAISE EXCEPTION 'unknown or disabled staff member' USING ERRCODE = 'no_data_found';
  END IF;
  v_exp := now() + make_interval(mins => p_ttl_minutes);
  INSERT INTO "staff_enrolments" ("staff_user_id", "code_hash", "issued_by", "expires_at") VALUES (p_target, p_code_hash, p_actor, v_exp);
  PERFORM app_staff_audit(p_actor, 'staff.enrol.issue', 'target=' || p_target::text);
  RETURN v_exp;
END
$$;
