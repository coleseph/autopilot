CREATE TABLE "staff_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"staff_user_id" uuid,
	"action" text NOT NULL,
	"detail" text,
	"trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_enrolments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"issued_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_security_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"aaguid" text NOT NULL,
	"sign_count" bigint DEFAULT 0 NOT NULL,
	"transports" text[],
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_staff_user_id_staff_users_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_enrolments" ADD CONSTRAINT "staff_enrolments_staff_user_id_staff_users_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_enrolments" ADD CONSTRAINT "staff_enrolments_issued_by_staff_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_security_keys" ADD CONSTRAINT "staff_security_keys_staff_user_id_staff_users_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_audit_events_staff_idx" ON "staff_audit_events" USING btree ("staff_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_enrolments_code_key" ON "staff_enrolments" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_security_keys_credential_key" ON "staff_security_keys" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX "staff_security_keys_staff_idx" ON "staff_security_keys" USING btree ("staff_user_id");
--> statement-breakpoint
-- T-512 part 2b (docs/design/T-512.md section 5): staff hardware keys, one-time enrolment codes and the
-- staff audit trail. These are system tables. No application role can read or write them directly:
-- every access is a SECURITY DEFINER function owned by autopilot_migrator, and only autopilot_support may
-- execute the staff_* ones. The worker role loses the blanket access it was given on staff_users in 0002.
REVOKE ALL ON "staff_users" FROM autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "auth_subject", "email", "role", "disabled_at", "created_at") ON "staff_users" TO autopilot_migrator;
--> statement-breakpoint
GRANT INSERT ("auth_subject", "email", "role") ON "staff_users" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("disabled_at") ON "staff_users" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "staff_security_keys", "staff_enrolments" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT ON "staff_audit_events" TO autopilot_migrator;
--> statement-breakpoint
CREATE TRIGGER "staff_security_keys_set_updated_at" BEFORE UPDATE ON "staff_security_keys" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "staff_enrolments_set_updated_at" BEFORE UPDATE ON "staff_enrolments" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "staff_audit_events_append_only" BEFORE UPDATE OR DELETE ON "staff_audit_events" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "staff_audit_events_no_truncate" BEFORE TRUNCATE ON "staff_audit_events" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_ck" CHECK ("action" in ('staff.sign_in', 'staff.sign_in_failed', 'staff.create', 'staff.disable', 'staff.enrol.issue', 'staff.key.enroll', 'staff.key.clone_suspected', 'staff.session.revoke_all', 'breakglass.request', 'breakglass.approve'));
--> statement-breakpoint
ALTER TABLE "staff_security_keys" ADD CONSTRAINT "staff_security_keys_aaguid_ck" CHECK ("aaguid" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
--> statement-breakpoint
COMMENT ON TABLE "staff_security_keys" IS 'owner=system item=T-512';
--> statement-breakpoint
COMMENT ON TABLE "staff_enrolments" IS 'owner=system item=T-512';
--> statement-breakpoint
COMMENT ON TABLE "staff_audit_events" IS 'owner=system item=T-512';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."staff_user_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."credential_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."public_key" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."aaguid" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."sign_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."transports" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."revoked_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_security_keys"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."staff_user_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."code_hash" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."issued_by" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."expires_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."consumed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_enrolments"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."staff_user_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."action" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."detail" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."trace_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "staff_audit_events"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE FUNCTION app_staff_audit(p_staff uuid, p_action text, p_detail text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  INSERT INTO "staff_audit_events" ("staff_user_id", "action", "detail", "trace_id")
  VALUES (p_staff, p_action, left(p_detail, 200), nullif(current_setting('app.trace_id', true), ''));
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_lookup(p_subject text) RETURNS TABLE (staff_id uuid, role text, email text, key_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  RETURN QUERY
  SELECT s."id", s."role", s."email",
         (SELECT count(*)::integer FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)
  FROM "staff_users" s
  WHERE s."auth_subject" = p_subject AND s."disabled_at" IS NULL AND s."role" IN ('support', 'admin');
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_keys(p_staff uuid) RETURNS TABLE (credential_id text, public_key text, aaguid text, sign_count bigint, transports text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  RETURN QUERY
  SELECT k."credential_id", k."public_key", k."aaguid", k."sign_count", k."transports"
  FROM "staff_security_keys" k JOIN "staff_users" s ON s."id" = k."staff_user_id"
  WHERE k."staff_user_id" = p_staff AND k."revoked_at" IS NULL AND s."disabled_at" IS NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_create(p_actor uuid, p_subject text, p_email text, p_role text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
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
CREATE FUNCTION staff_disable(p_actor uuid, p_target uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_actor = p_target THEN
    RAISE EXCEPTION 'cannot disable yourself' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "staff_users" SET "disabled_at" = now() WHERE "id" = p_target AND "disabled_at" IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown or already disabled staff member' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM app_staff_audit(p_actor, 'staff.disable', 'target=' || p_target::text);
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_list(p_actor uuid) RETURNS TABLE (id uuid, email text, role text, disabled_at timestamptz, key_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT s."id", s."email", s."role", s."disabled_at",
         (SELECT count(*)::integer FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)
  FROM "staff_users" s ORDER BY s."created_at", s."id" LIMIT 500;
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_enrol_issue(p_actor uuid, p_target uuid, p_code_hash text, p_ttl_minutes integer) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_exp timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND s."role" = 'admin') THEN
    RAISE EXCEPTION 'admin staff member required' USING ERRCODE = 'insufficient_privilege';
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
--> statement-breakpoint
CREATE FUNCTION staff_key_register(p_staff uuid, p_code_hash text, p_credential text, p_public_key text, p_aaguid text, p_transports text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
DECLARE v_enrol uuid;
BEGIN
  SELECT e."id" INTO v_enrol FROM "staff_enrolments" e JOIN "staff_users" s ON s."id" = e."staff_user_id"
  WHERE e."staff_user_id" = p_staff AND e."code_hash" = p_code_hash AND e."consumed_at" IS NULL
    AND e."expires_at" > now() AND s."disabled_at" IS NULL
  FOR UPDATE OF e;
  IF v_enrol IS NULL THEN
    RAISE EXCEPTION 'enrolment code is not valid' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "staff_enrolments" SET "consumed_at" = now() WHERE "id" = v_enrol;
  INSERT INTO "staff_security_keys" ("staff_user_id", "credential_id", "public_key", "aaguid", "transports")
  VALUES (p_staff, p_credential, p_public_key, p_aaguid, p_transports);
  PERFORM app_staff_audit(p_staff, 'staff.key.enroll', 'aaguid=' || p_aaguid);
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_key_counter(p_credential text, p_new_count bigint) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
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
  -- The counter went backwards or stood still: the key may have been cloned. Retire it.
  UPDATE "staff_security_keys" SET "revoked_at" = now() WHERE "id" = v_key;
  PERFORM app_staff_audit(v_staff, 'staff.key.clone_suspected', 'key=' || v_key::text);
  RETURN false;
END
$$;
--> statement-breakpoint
CREATE FUNCTION staff_record(p_staff uuid, p_action text, p_detail text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public SET app.auth_lookup = '' SET app.gmail_lookup = '' SET app.support_user = '' SET app.support_scope = '' SET app.support_check = '' AS $$
BEGIN
  IF p_action NOT IN ('staff.sign_in', 'staff.sign_in_failed', 'staff.session.revoke_all') THEN
    RAISE EXCEPTION 'action not allowed here' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM app_staff_audit(p_staff, p_action, p_detail);
END
$$;
--> statement-breakpoint
ALTER FUNCTION staff_lookup(text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_keys(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_create(uuid, text, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_disable(uuid, uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_list(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_enrol_issue(uuid, uuid, text, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_key_register(uuid, text, text, text, text, text[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_key_counter(text, bigint) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION staff_record(uuid, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION app_staff_audit(uuid, text, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_lookup(text), staff_keys(uuid), staff_create(uuid, text, text, text), staff_disable(uuid, uuid), staff_list(uuid), staff_enrol_issue(uuid, uuid, text, integer), staff_key_register(uuid, text, text, text, text, text[]), staff_key_counter(text, bigint), staff_record(uuid, text, text), app_staff_audit(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_lookup(text), staff_keys(uuid), staff_create(uuid, text, text, text), staff_disable(uuid, uuid), staff_list(uuid), staff_enrol_issue(uuid, uuid, text, integer), staff_key_register(uuid, text, text, text, text, text[]), staff_key_counter(text, bigint), staff_record(uuid, text, text) TO autopilot_support;
