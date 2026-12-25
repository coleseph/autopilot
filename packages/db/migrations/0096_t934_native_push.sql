-- T-934 part 1 (docs/design/T-934.md): native push (APNs, FCM) in the same table as web push.
-- Expand only. `provider` is nullable with a default until migration B (a later PR, once the
-- workers that read it are deployed) makes it NOT NULL. A native row belongs to a phone pairing;
-- the device token is sealed under the notify key (enc_device_token) and looked up by a keyed hash.
--
-- Deviation from the design (D2): the design's `pairing_id REFERENCES extension_pairings(id)` cannot
-- be built. T-901 stores one extension_pairings row per refresh token and groups them by the
-- non-unique `pairing_id` column, so there is no unique key to reference and no cascade. The
-- loader joins on that group instead (a row whose group has no live row is not a target), and every
-- revoke path deletes the push row in its own transaction (part 3).
ALTER TABLE "push_subscriptions" ADD COLUMN "provider" text DEFAULT 'webpush';--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "pairing_id" uuid;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "enc_device_token" "bytea";--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "device_token_hash" "bytea";--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "apns_env" text;--> statement-breakpoint
UPDATE "push_subscriptions" SET "provider" = 'webpush' WHERE "provider" IS NULL;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_provider_ck"
  CHECK ("provider" IN ('webpush', 'apns', 'fcm')) NOT VALID;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_apns_env_ck"
  CHECK ("apns_env" IS NULL OR "apns_env" IN ('sandbox', 'production')) NOT VALID;--> statement-breakpoint
-- A web push row has no native field; a native row has no web field and all three native ones.
-- apns_env is set on apns rows and only there.
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_shape_ck" CHECK (
  CASE
    WHEN "provider" IS NULL OR "provider" = 'webpush' THEN
      "pairing_id" IS NULL AND "enc_device_token" IS NULL AND "device_token_hash" IS NULL AND "apns_env" IS NULL
    WHEN "provider" = 'apns' THEN
      "pairing_id" IS NOT NULL AND "enc_device_token" IS NOT NULL AND "device_token_hash" IS NOT NULL
      AND "apns_env" IS NOT NULL
      AND "endpoint" IS NULL AND "p256dh" IS NULL AND "enc_auth_secret" IS NULL
    WHEN "provider" = 'fcm' THEN
      "pairing_id" IS NOT NULL AND "enc_device_token" IS NOT NULL AND "device_token_hash" IS NOT NULL
      AND "apns_env" IS NULL
      AND "endpoint" IS NULL AND "p256dh" IS NULL AND "enc_auth_secret" IS NULL
    ELSE false
  END) NOT VALID;--> statement-breakpoint
ALTER TABLE "push_subscriptions" VALIDATE CONSTRAINT "push_subscriptions_provider_ck";--> statement-breakpoint
ALTER TABLE "push_subscriptions" VALIDATE CONSTRAINT "push_subscriptions_apns_env_ck";--> statement-breakpoint
ALTER TABLE "push_subscriptions" VALIDATE CONSTRAINT "push_subscriptions_shape_ck";--> statement-breakpoint
-- A phone has at most one token; a token is on at most one row per provider.
CREATE UNIQUE INDEX "push_subscriptions_pairing_key" ON "push_subscriptions" USING btree ("pairing_id") WHERE "pairing_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_token_key" ON "push_subscriptions" USING btree ("provider", "device_token_hash") WHERE "device_token_hash" IS NOT NULL;--> statement-breakpoint
-- Analytics reads the S0 and S1 columns only, as the register says (T-101): never the sealed token or its hash.
GRANT SELECT ("provider", "pairing_id", "apns_env") ON "push_subscriptions" TO autopilot_analytics;--> statement-breakpoint
-- The targets that already accepted one notification, so a retry after a failure on another target
-- sends to the rest only (T-934 AC 1).
ALTER TABLE "notifications" ADD COLUMN "push_sent_to" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
GRANT SELECT ("push_sent_to") ON "notifications" TO autopilot_analytics;--> statement-breakpoint
-- Moving a phone to another account: the same token re-registers under a new user, and the unique
-- hash would collide with a row that user cannot see. Only the claim function below removes it, and
-- only while its own gate is open.
GRANT SELECT ("user_id", "device_token_hash") ON "push_subscriptions" TO autopilot_migrator;--> statement-breakpoint
GRANT DELETE ON "push_subscriptions" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "push_subscriptions_claim_gate" ON "push_subscriptions" FOR ALL TO autopilot_migrator
  USING (current_setting('app.push_token_claim', true) = 'on')
  WITH CHECK (current_setting('app.push_token_claim', true) = 'on');
--> statement-breakpoint
-- Removes the rows of OTHER users that hold this token hash and returns how many. It names no user
-- and returns no row, so it cannot be used to look a token up. The caller audits a non-zero count.
CREATE FUNCTION app_push_claim_native_token(p_hash bytea) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_rows integer;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a signed-in user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_hash IS NULL THEN
    RAISE EXCEPTION 'a token hash is required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.push_token_claim', 'on', true);
  DELETE FROM "push_subscriptions" WHERE "device_token_hash" = p_hash AND "user_id" <> v_user;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('app.push_token_claim', '', true);
  RETURN v_rows;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_push_claim_native_token(bytea) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_push_claim_native_token(bytea) FROM PUBLIC;
--> statement-breakpoint
-- The register route's role only: workers send, they never register a token.
GRANT EXECUTE ON FUNCTION app_push_claim_native_token(bytea) TO autopilot_app;
--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."provider" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."pairing_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."enc_device_token" IS 'class=S2 flags=K';--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."device_token_hash" IS 'class=S2 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "push_subscriptions"."apns_env" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "notifications"."push_sent_to" IS 'class=S1 flags=';--> statement-breakpoint
-- The new gate is pinned on every definer function, this one included (its body opens it on purpose).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.push_token_claim = ''''', r.fn);
  END LOOP;
END $$;
