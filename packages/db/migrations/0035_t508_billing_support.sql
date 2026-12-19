-- T-508 part 2c (docs/design/T-508.md sections 5 and 11), expand only.
--
-- 1. Duplicate-card checks cover every retained K_billing version: app_card_active_elsewhere takes
--    an array of HMACs, one per key version (the outreach suppression pattern, 0028), so a key
--    rotation never lets a card that already pays for another account through.
-- 2. Support path for a duplicate-card block: a staff member, with the user's support grant for
--    the account scope, records a card exception. The user's blocked subscriptions are unblocked and
--    the next sync lets that card pay for this account too. Audited as support.billing.allow_card.
-- 3. Nightly reconcile: app_billing_reconcile_users() lists, by user id only, the accounts to
--    re-sync from Stripe and whether their last sync is stale.

-- billing_card_exceptions (system): cards support has cleared for one account (AB-06 exception).
CREATE TABLE "billing_card_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"fingerprint_hmac" bytea NOT NULL,
	"key_version" integer NOT NULL,
	"ticket_ref" text NOT NULL,
	"granted_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_card_exceptions_ticket_ck" CHECK ("ticket_ref" ~ '^[A-Za-z0-9-]{1,40}$')
);
--> statement-breakpoint
ALTER TABLE "billing_card_exceptions" ADD CONSTRAINT "billing_card_exceptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_card_exceptions_user_card_key" ON "billing_card_exceptions" USING btree ("user_id","fingerprint_hmac");--> statement-breakpoint
CREATE TRIGGER "billing_card_exceptions_set_updated_at" BEFORE UPDATE ON "billing_card_exceptions" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "billing_card_exceptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_card_exceptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The sync reads the scoped user's exceptions only; only the support function writes them.
CREATE POLICY "billing_card_exceptions_sync_read" ON "billing_card_exceptions" FOR SELECT TO autopilot_worker
  USING (app_current_system_scope() = 'billing_sync' AND "user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "billing_card_exceptions_support_insert" ON "billing_card_exceptions" FOR INSERT TO autopilot_migrator
  WITH CHECK ("user_id" = app_support_subject() AND app_support_scope() = 'billing');
--> statement-breakpoint
CREATE POLICY "billing_card_exceptions_support_read" ON "billing_card_exceptions" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'billing');
--> statement-breakpoint
GRANT SELECT ON "billing_card_exceptions" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "billing_card_exceptions" IS 'owner=system item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."fingerprint_hmac" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."key_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."ticket_ref" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."granted_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_card_exceptions"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
-- The support function reads the user's cards and unblocks their subscriptions, for one user only.
CREATE POLICY "payment_fingerprints_support_billing" ON "payment_fingerprints" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'billing');
--> statement-breakpoint
CREATE POLICY "subscriptions_support_billing_read" ON "subscriptions" FOR SELECT TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'billing');
--> statement-breakpoint
CREATE POLICY "subscriptions_support_unblock" ON "subscriptions" FOR UPDATE TO autopilot_migrator
  USING ("user_id" = app_support_subject() AND app_support_scope() = 'billing')
  WITH CHECK ("user_id" = app_support_subject() AND app_support_scope() = 'billing');
--> statement-breakpoint
GRANT SELECT ("user_id", "stripe_subscription_id", "fingerprint_hmac", "key_version") ON "payment_fingerprints" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("user_id", "stripe_subscription_id", "blocked_reason"), UPDATE ("blocked_reason") ON "subscriptions" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT ON "billing_card_exceptions" TO autopilot_migrator;
--> statement-breakpoint
ALTER POLICY "audit_events_support_insert" ON "audit_events"
  WITH CHECK ("user_id" IS NOT NULL AND "actor" LIKE 'support:%'
    AND "action" IN ('support.data.view', 'support.sessions.revoke', 'support.billing.allow_card'));
--> statement-breakpoint
-- Support path (watchdog carry-over 2). Needs the user's active support grant for the account
-- scope (their consent) and a support or admin staff member; writes the audit row first.
-- Returns the number of subscriptions unblocked.
CREATE FUNCTION support_billing_allow_card(p_user uuid, p_grant uuid, p_ticket text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_count integer;
BEGIN
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app_support_authorize(p_user, p_grant, 'account');
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (p_user, 'support:' || v_staff::text, 'support.billing.allow_card', 'user', p_user::text,
            'support_ticket', nullif(current_setting('app.trace_id', true), ''));
  PERFORM set_config('app.support_scope', 'billing', true);
  INSERT INTO "billing_card_exceptions" ("user_id", "fingerprint_hmac", "key_version", "ticket_ref", "granted_by")
    SELECT DISTINCT ON (f."fingerprint_hmac") p_user, f."fingerprint_hmac", f."key_version", p_ticket, v_staff
      FROM "payment_fingerprints" f
      JOIN "subscriptions" s ON s."stripe_subscription_id" = f."stripe_subscription_id" AND s."user_id" = p_user
     WHERE f."user_id" = p_user AND s."blocked_reason" = 'duplicate_payment_method'
    ON CONFLICT ("user_id", "fingerprint_hmac") DO NOTHING;
  UPDATE "subscriptions" SET "blocked_reason" = NULL
   WHERE "user_id" = p_user AND "blocked_reason" = 'duplicate_payment_method';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM app_support_close();
  RETURN v_count;
END $$;
--> statement-breakpoint
ALTER FUNCTION support_billing_allow_card(uuid, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION support_billing_allow_card(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_billing_allow_card(uuid, uuid, text) TO autopilot_support;
--> statement-breakpoint
-- Key-rotation-safe duplicate check (watchdog carry-over on #169): the card hashed under every
-- retained key version. Yes or no only.
CREATE FUNCTION app_card_active_elsewhere(p_hmacs bytea[], p_user uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
DECLARE
  v_found boolean;
BEGIN
  IF p_hmacs IS NULL OR cardinality(p_hmacs) = 0 OR cardinality(p_hmacs) > 8 THEN
    RAISE EXCEPTION 'between 1 and 8 card hashes' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.billing_lookup', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM "payment_fingerprints"
     WHERE "fingerprint_hmac" = ANY (p_hmacs) AND "active" AND "user_id" <> p_user
  ) INTO v_found;
  PERFORM set_config('app.billing_lookup', '', true);
  RETURN v_found;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_card_active_elsewhere(bytea[], uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_card_active_elsewhere(bytea[], uuid) TO autopilot_worker;
--> statement-breakpoint
-- Reconcile (design section 5): users on a paid plan, or with a subscription row synced or changed
-- since p_since. Ids and a staleness flag only.
CREATE POLICY "entitlements_gate" ON "entitlements" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.billing_lookup', true) = 'on');
--> statement-breakpoint
CREATE POLICY "subscriptions_gate" ON "subscriptions" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.billing_lookup', true) = 'on');
--> statement-breakpoint
GRANT SELECT ("user_id", "source", "computed_at") ON "entitlements" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_billing_reconcile_users(p_since timestamptz, p_stale_before timestamptz)
  RETURNS TABLE (user_id uuid, stale boolean)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.billing_lookup', 'on', true);
  RETURN QUERY
    WITH due AS (
      SELECT e."user_id" FROM "entitlements" e WHERE e."source" = 'stripe'
      UNION
      SELECT s."user_id" FROM "subscriptions" s
       WHERE s."stripe_subscription_id" IS NOT NULL
         AND (s."synced_at" >= p_since OR s."updated_at" >= p_since)
    )
    SELECT d."user_id",
           coalesce((SELECT max(s."synced_at") FROM "subscriptions" s WHERE s."user_id" = d."user_id")
                    < p_stale_before, true)
      FROM due d
     ORDER BY d."user_id";
  PERFORM set_config('app.billing_lookup', '', true);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_reconcile_users(timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_billing_reconcile_users(timestamptz, timestamptz) TO autopilot_worker;
--> statement-breakpoint
SELECT app_breakglass_cover();
