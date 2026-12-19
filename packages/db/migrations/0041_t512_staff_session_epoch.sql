-- T-512 follow-up: sign a staff member out of every session at once. Admin sessions are sealed cookies, so they
-- cannot be revoked one by one; instead each cookie carries the member's `session_epoch` and every request compares it
-- with the current value (staff_lookup returns it). Bumping the epoch invalidates all cookies issued before. The epoch
-- is bumped by staff_sign_out_all (yourself, or any member by an admin with a security key) and whenever a key is
-- retired as possibly cloned. Expand-only: the column has a default, and the lookup gains one result column.
ALTER TABLE "staff_users" ADD COLUMN "session_epoch" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
COMMENT ON COLUMN "staff_users"."session_epoch" IS 'class=S0 flags=';
--> statement-breakpoint
GRANT SELECT ("session_epoch"), UPDATE ("session_epoch") ON "staff_users" TO autopilot_migrator;
--> statement-breakpoint
DROP FUNCTION staff_lookup(text);
--> statement-breakpoint
CREATE FUNCTION staff_lookup(p_subject text) RETURNS TABLE (staff_id uuid, role text, email text, key_count integer, session_epoch integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT s."id", s."role", s."email",
         (SELECT count(*)::integer FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL),
         s."session_epoch"
  FROM "staff_users" s
  WHERE s."auth_subject" = p_subject AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
END
$$;
--> statement-breakpoint
ALTER FUNCTION staff_lookup(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_lookup(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_lookup(text) TO autopilot_support;
--> statement-breakpoint
-- A key that goes backwards is retired as possibly cloned; the member's other sessions end with it.
CREATE OR REPLACE FUNCTION staff_key_counter(p_credential text, p_new_count bigint) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_key uuid; v_staff uuid; v_old bigint;
BEGIN
  SELECT k."id", k."staff_user_id", k."sign_count" INTO v_key, v_staff, v_old
  FROM "staff_security_keys" k JOIN "staff_users" s ON s."id" = k."staff_user_id"
  WHERE k."credential_id" = p_credential AND k."revoked_at" IS NULL AND s."disabled_at" IS NULL
  FOR UPDATE OF k;
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'unknown key' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_new_count > v_old OR (p_new_count = 0 AND v_old = 0) THEN
    UPDATE "staff_security_keys" SET "sign_count" = p_new_count WHERE "id" = v_key;
    RETURN true;
  END IF;
  UPDATE "staff_security_keys" SET "revoked_at" = now() WHERE "id" = v_key;
  UPDATE "staff_users" SET "session_epoch" = "session_epoch" + 1 WHERE "id" = v_staff;
  PERFORM app_staff_audit(v_staff, 'staff.key.clone_suspected', 'key=' || v_key::text);
  RETURN false;
END
$$;
--> statement-breakpoint
-- Yourself, or any member when the actor is an active admin with a security key. Audited as staff.session.revoke_all.
CREATE FUNCTION staff_sign_out_all(p_actor uuid, p_target uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = ''
SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_epoch integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL) THEN
    RAISE EXCEPTION 'active staff member required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_actor <> p_target AND NOT EXISTS (
    SELECT 1 FROM "staff_users" s
     WHERE s."id" = p_actor AND s."role" = 'admin'
       AND EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)
  ) THEN
    RAISE EXCEPTION 'admin with a security key required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "staff_users" SET "session_epoch" = "session_epoch" + 1 WHERE "id" = p_target RETURNING "session_epoch" INTO v_epoch;
  IF v_epoch IS NULL THEN
    RAISE EXCEPTION 'unknown staff member' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM app_staff_audit(p_actor, 'staff.session.revoke_all', 'target=' || p_target::text || ' epoch=' || v_epoch::text);
  RETURN v_epoch;
END
$$;
--> statement-breakpoint
ALTER FUNCTION staff_sign_out_all(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_sign_out_all(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_sign_out_all(uuid, uuid) TO autopilot_support;
