-- T-508 part 1 (docs/design/T-508.md section 3): entitlements, billing customer and card links,
-- and webhook bookkeeping. Expand only: subscriptions.current_period_end (text) stays and is no
-- longer read; a later contract step drops it.
--
-- entitlements is the one row the API reads to enforce plan limits. Only the billing worker writes
-- it (and subscriptions), from state it fetched from Stripe itself (TM-BIL-01, TM-BIL-02): the app
-- role keeps SELECT only, so even a bug in an API route cannot grant a plan.
CREATE TABLE "entitlements" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan_key" text NOT NULL,
	"catalog_version" integer NOT NULL,
	"daily_cap" integer NOT NULL,
	"weekly_cap" integer NOT NULL,
	"voice_minutes_month" integer NOT NULL,
	"agent_drafts_week" integer NOT NULL,
	"stripe_subscription_id" text,
	"source" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entitlements_plan_key_ck" CHECK ("entitlements"."plan_key" in ('free', 'pro')),
	CONSTRAINT "entitlements_source_ck" CHECK ("entitlements"."source" in ('stripe', 'free_default')),
	-- Mirrors HARD_DAILY_CEILING / HARD_WEEKLY_CEILING (packages/core/src/profiles/limits.ts).
	CONSTRAINT "entitlements_caps_ck" CHECK ("entitlements"."daily_cap" BETWEEN 0 AND 25 AND "entitlements"."weekly_cap" BETWEEN 0 AND 100
	  AND "entitlements"."voice_minutes_month" >= 0 AND "entitlements"."agent_drafts_week" >= 0)
);
--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "entitlements_user_key" ON "entitlements" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "entitlements_set_updated_at" BEFORE UPDATE ON "entitlements" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "entitlements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "entitlements" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "entitlements_user_isolation" ON "entitlements" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT ON "entitlements" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "entitlements" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "plan_key", "catalog_version", "daily_cap", "weekly_cap", "voice_minutes_month", "agent_drafts_week", "source", "computed_at", "created_at", "updated_at") ON "entitlements" TO autopilot_analytics;
--> statement-breakpoint
CREATE POLICY "entitlements_analytics_read" ON "entitlements" FOR SELECT TO autopilot_analytics USING (true);
--> statement-breakpoint
COMMENT ON TABLE "entitlements" IS 'owner=user item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."plan_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."catalog_version" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."daily_cap" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."weekly_cap" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."voice_minutes_month" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."agent_drafts_week" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."stripe_subscription_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."source" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."computed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- subscriptions: Stripe state as last synced. The app role may only read it from now on.
ALTER TABLE "subscriptions" ADD COLUMN "price_lookup_key" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "stripe_status" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "cancel_at_period_end" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "period_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_blocked_reason_ck" CHECK ("blocked_reason" IS NULL OR "blocked_reason" IN ('duplicate_payment_method'));--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_stripe_subscription_key" ON "subscriptions" USING btree ("stripe_subscription_id") WHERE "stripe_subscription_id" IS NOT NULL;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "subscriptions" FROM autopilot_app;--> statement-breakpoint
GRANT SELECT ("price_lookup_key", "stripe_status", "cancel_at_period_end", "period_end", "blocked_reason", "synced_at") ON "subscriptions" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."price_lookup_key" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."stripe_status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."cancel_at_period_end" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."period_end" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."blocked_reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."synced_at" IS 'class=S1 flags=';--> statement-breakpoint
-- billing_customers (system): maps a Stripe customer from a webhook to its user, before the user is
-- known. The app role has no access. The worker reads and writes only the scoped user's row under
-- billing_sync; the cross-user lookup is app_billing_customer_user(), which returns one user id.
CREATE TABLE "billing_customers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_customers" ADD CONSTRAINT "billing_customers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_customers_user_key" ON "billing_customers" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_customers_customer_key" ON "billing_customers" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE TRIGGER "billing_customers_set_updated_at" BEFORE UPDATE ON "billing_customers" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "billing_customers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_customers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "billing_customers_sync" ON "billing_customers" FOR ALL TO autopilot_worker
  USING (app_current_system_scope() = 'billing_sync' AND "user_id" = app_current_user_id())
  WITH CHECK (app_current_system_scope() = 'billing_sync' AND "user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "billing_customers" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "billing_customers" IS 'owner=system item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."stripe_customer_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
-- payment_fingerprints (system): one active paid subscription per card (S1, AB-06). The card's
-- Stripe fingerprint is stored only as HMAC-SHA-256 under K_billing. The partial unique index is
-- the race guard behind the worker's advisory lock: a second active row for one card fails.
CREATE TABLE "payment_fingerprints" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"stripe_subscription_id" text NOT NULL,
	"fingerprint_hmac" bytea NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"active" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment_fingerprints" ADD CONSTRAINT "payment_fingerprints_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_fingerprints_subscription_key" ON "payment_fingerprints" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_fingerprints_active_key" ON "payment_fingerprints" USING btree ("fingerprint_hmac") WHERE "active";--> statement-breakpoint
CREATE INDEX "payment_fingerprints_user_idx" ON "payment_fingerprints" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "payment_fingerprints_set_updated_at" BEFORE UPDATE ON "payment_fingerprints" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "payment_fingerprints" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_fingerprints" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The worker sees and writes only the scoped user's rows. Duplicate detection across users goes
-- through app_card_active_elsewhere(), which answers yes or no and reveals no row.
CREATE POLICY "payment_fingerprints_sync_write" ON "payment_fingerprints" FOR ALL TO autopilot_worker
  USING (app_current_system_scope() = 'billing_sync' AND "user_id" = app_current_user_id())
  WITH CHECK (app_current_system_scope() = 'billing_sync' AND "user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_fingerprints" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "payment_fingerprints" IS 'owner=system item=T-508';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."stripe_subscription_id" IS 'class=S2 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."fingerprint_hmac" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."key_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."active" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
-- stripe_webhook_events: ordering and routing data for the sync (the unique event id index exists).
ALTER TABLE "stripe_webhook_events" ADD COLUMN "stripe_created" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD COLUMN "customer_id" text;--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."stripe_created" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."customer_id" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."attempts" IS 'class=S0 flags=';;--> statement-breakpoint
-- Cross-user billing lookups (definer-gate rule, see 0020): each function opens its own gate for one
-- statement and closes it; every other gate is pinned to ''. The gate policies below are the only
-- way the owning role reads these tables, and only while a function holds the gate open.
CREATE POLICY "billing_customers_gate" ON "billing_customers" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.billing_lookup', true) = 'on');
--> statement-breakpoint
CREATE POLICY "payment_fingerprints_gate" ON "payment_fingerprints" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.billing_lookup', true) = 'on');
--> statement-breakpoint
-- Existing definer functions pin the new gate too, so none of them can run with it open.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.billing_lookup = %L', f.sig, '');
  END LOOP;
END $$;
--> statement-breakpoint
-- Which user owns this Stripe customer (webhook routing, T-508 section 4). One id or NULL.
CREATE FUNCTION app_billing_customer_user(p_customer text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  PERFORM set_config('app.billing_lookup', 'on', true);
  SELECT "user_id" INTO v_user FROM "billing_customers" WHERE "stripe_customer_id" = p_customer;
  PERFORM set_config('app.billing_lookup', '', true);
  RETURN v_user;
END $$;
--> statement-breakpoint
-- Does another user hold an active subscription on this card (S1, AB-06)? Yes or no only.
CREATE FUNCTION app_card_active_elsewhere(p_hmac bytea, p_user uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
DECLARE
  v_found boolean;
BEGIN
  PERFORM set_config('app.billing_lookup', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM "payment_fingerprints"
     WHERE "fingerprint_hmac" = p_hmac AND "active" AND "user_id" <> p_user
  ) INTO v_found;
  PERFORM set_config('app.billing_lookup', '', true);
  RETURN v_found;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_customer_user(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_card_active_elsewhere(bytea, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_billing_customer_user(text) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_card_active_elsewhere(bytea, uuid) TO autopilot_worker;
--> statement-breakpoint
-- Break-glass reads the new tables' readable columns (0031: new tables stay invisible until covered).
SELECT app_breakglass_cover();
