-- T-717 part 1 (docs/design/T-717.md sections 5, 6 and 10): unsubscribe tokens, email suppression and
-- soft-bounce counting. Expand only.
--
-- Three system-owned tables with no grants for the app or worker roles. They are reached only
-- through SECURITY DEFINER functions owned by autopilot_migrator, whose policies open only while the
-- gate GUC app.notify_lookup is on (every other definer function pins it to '' in the loop at the
-- end, and DEFINER_GATES lists it).
--   notify_unsub_generation / _register / _rotate   token upkeep for one user (worker, API on rotate)
--   notify_unsubscribe(token_hash, kind)            public redeem; always returns true (no oracle)
--   notify_is_suppressed(hashes)                    worker, scope notification_send: checked before a send
--   notify_suppress / notify_soft_bounce            worker, scope notification_suppress: from bounce events
-- The raw token and the raw address are never stored; every value arriving here is already an
-- HMAC-SHA-256 under K_notify (notify-hmac-key), computed by the caller.
CREATE TABLE "notification_unsubscribe_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" "bytea",
	"generation" integer DEFAULT 1 NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_unsubscribe_tokens_generation_ck" CHECK ("notification_unsubscribe_tokens"."generation" >= 1)
);
--> statement-breakpoint
CREATE TABLE "email_suppressions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"address_hash" "bytea",
	"reason" text NOT NULL,
	"source_message_id_hash" "bytea",
	"key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_suppressions_reason_ck" CHECK ("email_suppressions"."reason" in ('hard_bounce', 'complaint', 'soft_bounce_repeat', 'staff'))
);
--> statement-breakpoint
CREATE TABLE "email_soft_bounces" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"address_hash" "bytea",
	"key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_unsubscribe_tokens" ADD CONSTRAINT "notification_unsubscribe_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_unsubscribe_tokens_user_key" ON "notification_unsubscribe_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_unsubscribe_tokens_hash_key" ON "notification_unsubscribe_tokens" USING btree ("token_hash") WHERE "notification_unsubscribe_tokens"."token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "email_suppressions_address_key" ON "email_suppressions" USING btree ("address_hash");--> statement-breakpoint
CREATE INDEX "email_soft_bounces_address_idx" ON "email_soft_bounces" USING btree ("address_hash","created_at");--> statement-breakpoint
CREATE TRIGGER "notification_unsubscribe_tokens_set_updated_at" BEFORE UPDATE ON "notification_unsubscribe_tokens" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "email_suppressions_set_updated_at" BEFORE UPDATE ON "email_suppressions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "email_soft_bounces_set_updated_at" BEFORE UPDATE ON "email_soft_bounces" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "notification_unsubscribe_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notification_unsubscribe_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_suppressions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_soft_bounces" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_soft_bounces" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "notification_unsubscribe_tokens_notify_gate" ON "notification_unsubscribe_tokens" FOR ALL TO autopilot_migrator
  USING (current_setting('app.notify_lookup', true) = 'on')
  WITH CHECK (current_setting('app.notify_lookup', true) = 'on');--> statement-breakpoint
CREATE POLICY "email_suppressions_notify_gate" ON "email_suppressions" FOR ALL TO autopilot_migrator
  USING (current_setting('app.notify_lookup', true) = 'on')
  WITH CHECK (current_setting('app.notify_lookup', true) = 'on');--> statement-breakpoint
CREATE POLICY "email_soft_bounces_notify_gate" ON "email_soft_bounces" FOR ALL TO autopilot_migrator
  USING (current_setting('app.notify_lookup', true) = 'on')
  WITH CHECK (current_setting('app.notify_lookup', true) = 'on');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "notification_unsubscribe_tokens" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT, INSERT ON "email_suppressions" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "email_soft_bounces" TO autopilot_migrator;--> statement-breakpoint
-- The unsubscribe function edits the preferences of the user the token names (and creates the row
-- when the user never saved settings), only while the gate is on.
CREATE POLICY "user_settings_notify_gate" ON "user_settings" FOR ALL TO autopilot_migrator
  USING (current_setting('app.notify_lookup', true) = 'on')
  WITH CHECK (current_setting('app.notify_lookup', true) = 'on');--> statement-breakpoint
GRANT SELECT, INSERT ("user_id", "notification_prefs"), UPDATE ("notification_prefs", "updated_at") ON "user_settings" TO autopilot_migrator;--> statement-breakpoint
-- The functions' audit rows: a user's own opt-out (actor link), and a suppression with no user.
CREATE POLICY "audit_events_notify_insert" ON "audit_events" FOR INSERT TO autopilot_migrator
  WITH CHECK (current_setting('app.notify_lookup', true) = 'on'
    AND (("user_id" IS NOT NULL AND "actor" = 'link' AND "action" = 'notify.unsubscribed')
      OR ("user_id" IS NULL AND "actor" = 'system' AND "action" = 'notify.suppressed')));--> statement-breakpoint
COMMENT ON TABLE "notification_unsubscribe_tokens" IS 'owner=system item=T-717';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."token_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."generation" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."key_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "notification_unsubscribe_tokens"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "email_suppressions" IS 'owner=system item=T-717';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."address_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."source_message_id_hash" IS 'class=S1 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."key_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_suppressions"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "email_soft_bounces" IS 'owner=system item=T-717';--> statement-breakpoint
COMMENT ON COLUMN "email_soft_bounces"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_soft_bounces"."address_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "email_soft_bounces"."key_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_soft_bounces"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "email_soft_bounces"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
-- Token upkeep. The row for the scoped user is created on first use with generation 1 and no hash;
-- the worker derives HMAC(K_notify, user || generation) and registers its hash for that generation.
CREATE FUNCTION notify_unsub_generation()
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE v_user uuid := app_current_user_id(); v_gen integer;
BEGIN
  IF v_user IS NULL OR app_current_system_scope() IS DISTINCT FROM 'notification_send' THEN
    RAISE EXCEPTION 'token upkeep needs system scope notification_send and a user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  INSERT INTO "notification_unsubscribe_tokens" ("user_id") VALUES (v_user)
    ON CONFLICT ("user_id") DO NOTHING;
  SELECT t."generation" INTO v_gen FROM "notification_unsubscribe_tokens" t WHERE t."user_id" = v_user;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN v_gen;
END $$;
--> statement-breakpoint
-- Registers the hash for a generation. False when the generation moved on (rotated meanwhile).
CREATE FUNCTION notify_unsub_register(p_hash bytea, p_generation integer, p_key_version integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE v_user uuid := app_current_user_id(); v_n integer;
BEGIN
  IF v_user IS NULL OR app_current_system_scope() IS DISTINCT FROM 'notification_send' THEN
    RAISE EXCEPTION 'token upkeep needs system scope notification_send and a user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hash IS NULL OR octet_length(p_hash) <> 32 OR p_generation IS NULL OR p_generation < 1
     OR p_key_version IS NULL OR p_key_version < 1 THEN
    RAISE EXCEPTION 'bad token registration' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  UPDATE "notification_unsubscribe_tokens"
     SET "token_hash" = p_hash, "key_version" = p_key_version
   WHERE "user_id" = v_user AND "generation" = p_generation;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN v_n = 1;
END $$;
--> statement-breakpoint
-- Invalidates the user's current token (an email change, T-717 section 5): the old link then
-- matches nothing and the next send registers a new generation. Any user transaction may call it.
CREATE FUNCTION notify_unsub_rotate()
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE v_user uuid := app_current_user_id();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'rotating a token needs a user transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  UPDATE "notification_unsubscribe_tokens"
     SET "token_hash" = NULL, "generation" = "generation" + 1
   WHERE "user_id" = v_user;
  PERFORM set_config('app.notify_lookup', '', true);
END $$;
--> statement-breakpoint
-- The public redeem. Always returns true, whether or not the token matched, so the route cannot be
-- used to learn which tokens exist. p_kind is one kind, or 'all' (also the fallback for any other
-- value: an odd request never leaves the user subscribed to more than they asked to drop).
CREATE FUNCTION notify_unsubscribe(p_token_hash bytea, p_kind text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE
  v_user uuid;
  v_all text[] := ARRAY['needs_you', 'interview', 'status_change', 'digest'];
  v_kinds text[];
  v_prefs jsonb;
  v_map jsonb;
  v_k text;
  v_entry jsonb;
BEGIN
  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN true;
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  SELECT t."user_id" INTO v_user FROM "notification_unsubscribe_tokens" t WHERE t."token_hash" = p_token_hash;
  IF v_user IS NOT NULL THEN
    v_kinds := CASE WHEN p_kind = ANY (v_all) THEN ARRAY[p_kind] ELSE v_all END;
    SELECT s."notification_prefs" INTO v_prefs FROM "user_settings" s WHERE s."user_id" = v_user;
    IF v_prefs IS NULL OR jsonb_typeof(v_prefs) <> 'object' THEN v_prefs := '{}'::jsonb; END IF;
    v_map := v_prefs -> 'kinds';
    IF v_map IS NULL OR jsonb_typeof(v_map) <> 'object' THEN v_map := '{}'::jsonb; END IF;
    FOREACH v_k IN ARRAY v_kinds LOOP
      v_entry := v_map -> v_k;
      IF v_entry IS NULL OR jsonb_typeof(v_entry) <> 'object' THEN v_entry := '{}'::jsonb; END IF;
      v_map := jsonb_set(v_map, ARRAY[v_k], v_entry || '{"email": false}'::jsonb, true);
    END LOOP;
    v_prefs := jsonb_set(v_prefs, '{kinds}', v_map, true);
    INSERT INTO "user_settings" ("user_id", "notification_prefs") VALUES (v_user, v_prefs)
      ON CONFLICT ("user_id") DO UPDATE SET "notification_prefs" = EXCLUDED."notification_prefs";
    INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
      VALUES (v_user, 'link', 'notify.unsubscribed', 'notification_prefs',
              CASE WHEN array_length(v_kinds, 1) = 1 THEN v_kinds[1] ELSE 'all' END, NULL, NULL);
  END IF;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN true;
END $$;
--> statement-breakpoint
-- Is any of these address hashes suppressed? The caller passes the address hashed under every
-- retained key version, so a key rotation never un-suppresses anyone. Checked before every send.
CREATE FUNCTION notify_is_suppressed(p_hashes bytea[])
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE v_found boolean;
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'notification_send' THEN
    RAISE EXCEPTION 'the suppression check needs system scope notification_send' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hashes IS NULL OR cardinality(p_hashes) = 0 OR cardinality(p_hashes) > 8 THEN
    RAISE EXCEPTION 'one to eight hashes expected' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  SELECT EXISTS (SELECT 1 FROM "email_suppressions" e WHERE e."address_hash" = ANY (p_hashes)) INTO v_found;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN v_found;
END $$;
--> statement-breakpoint
-- Records a permanent bounce or a complaint. Idempotent. Audits the reason only, never the address.
CREATE FUNCTION notify_suppress(p_hash bytea, p_reason text, p_source_hash bytea, p_key_version integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE v_n integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'notification_suppress' THEN
    RAISE EXCEPTION 'suppression needs system scope notification_suppress and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hash IS NULL OR octet_length(p_hash) <> 32
     OR p_reason IS NULL OR p_reason NOT IN ('hard_bounce', 'complaint')
     OR (p_source_hash IS NOT NULL AND octet_length(p_source_hash) <> 32)
     OR p_key_version IS NULL OR p_key_version < 1 THEN
    RAISE EXCEPTION 'bad suppression' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  INSERT INTO "email_suppressions" ("address_hash", "reason", "source_message_id_hash", "key_version")
    VALUES (p_hash, p_reason, p_source_hash, p_key_version)
    ON CONFLICT ("address_hash") DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
      VALUES (NULL, 'system', 'notify.suppressed', 'email_suppression', NULL, p_reason, NULL);
  END IF;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN v_n = 1;
END $$;
--> statement-breakpoint
-- Counts a transient bounce. Three in seven days for the same address suppress it with the reason
-- soft_bounce_repeat. True when this call added the suppression.
CREATE FUNCTION notify_soft_bounce(p_hash bytea, p_key_version integer)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
AS $$
DECLARE v_count integer; v_n integer := 0;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'notification_suppress' THEN
    RAISE EXCEPTION 'suppression needs system scope notification_suppress and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hash IS NULL OR octet_length(p_hash) <> 32 OR p_key_version IS NULL OR p_key_version < 1 THEN
    RAISE EXCEPTION 'bad soft bounce' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  DELETE FROM "email_soft_bounces" WHERE "created_at" < now() - interval '7 days';
  INSERT INTO "email_soft_bounces" ("address_hash", "key_version") VALUES (p_hash, p_key_version);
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
ALTER FUNCTION notify_unsub_generation() OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION notify_unsub_register(bytea, integer, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION notify_unsub_rotate() OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION notify_unsubscribe(bytea, text) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION notify_is_suppressed(bytea[]) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION notify_suppress(bytea, text, bytea, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION notify_soft_bounce(bytea, integer) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_unsub_generation() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_unsub_register(bytea, integer, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_unsub_rotate() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_unsubscribe(bytea, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_is_suppressed(bytea[]) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_suppress(bytea, text, bytea, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION notify_soft_bounce(bytea, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_unsub_generation() TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_unsub_register(bytea, integer, integer) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_unsub_rotate() TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_unsubscribe(bytea, text) TO autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_is_suppressed(bytea[]) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_suppress(bytea, text, bytea, integer) TO autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_soft_bounce(bytea, integer) TO autopilot_worker;--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname NOT LIKE 'notify_%'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.notify_lookup = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
SELECT app_breakglass_cover();
