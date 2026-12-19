-- T-508 part 1 (docs/design/T-508.md section 3): entitlements, billing customers, payment fingerprints and the
-- webhook/subscription columns the billing sync needs. Expand only.
ALTER TABLE "subscriptions" ADD COLUMN "price_lookup_key" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "stripe_status" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "cancel_at_period_end" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "period_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "fingerprint_hmac" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_stripe_subscription_key" ON "subscriptions" USING btree ("stripe_subscription_id");--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD COLUMN "stripe_created" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD COLUMN "customer_id" text;--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE "billing_customers" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_customers_stripe_customer_id_unique" UNIQUE("stripe_customer_id"),
	CONSTRAINT "billing_customers_user_id_unique" UNIQUE("user_id")
);--> statement-breakpoint
CREATE TABLE "entitlements" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan_key" text NOT NULL,
	"catalog_version" integer NOT NULL,
	"daily_cap" integer NOT NULL,
	"weekly_cap" integer NOT NULL,
	"voice_minutes_month" integer NOT NULL,
	"agent_drafts_week" integer NOT NULL,
	"source" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entitlements_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "entitlements_source_ck" CHECK ("entitlements"."source" in ('stripe', 'free_default')),
	CONSTRAINT "entitlements_caps_ck" CHECK ("entitlements"."daily_cap" >= 0 and "entitlements"."weekly_cap" >= 0 and "entitlements"."voice_minutes_month" >= 0 and "entitlements"."agent_drafts_week" >= 0)
);--> statement-breakpoint
CREATE TABLE "payment_fingerprints" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"fingerprint_hmac" text NOT NULL,
	"user_id" uuid NOT NULL,
	"stripe_subscription_id" text NOT NULL,
	"active" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "billing_customers" ADD CONSTRAINT "billing_customers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entitlements" ADD CONSTRAINT "entitlements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_fingerprints" ADD CONSTRAINT "payment_fingerprints_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_fingerprints_active_key" ON "payment_fingerprints" USING btree ("fingerprint_hmac") WHERE "payment_fingerprints"."active";--> statement-breakpoint
CREATE UNIQUE INDEX "payment_fingerprints_subscription_key" ON "payment_fingerprints" USING btree ("stripe_subscription_id");--> statement-breakpoint
-- Updated-at triggers, like every table.
CREATE TRIGGER "billing_customers_set_updated_at" BEFORE UPDATE ON "billing_customers" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "entitlements_set_updated_at" BEFORE UPDATE ON "entitlements" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
CREATE TRIGGER "payment_fingerprints_set_updated_at" BEFORE UPDATE ON "payment_fingerprints" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
-- System tables with a user_id: only the worker role, and only under a billing scope. The webhook scope finds the
-- user of a Stripe customer before any user is known; checkout links a customer for its own user; the sync reads
-- every fingerprint (to see whether a card pays elsewhere) but writes only its own user's rows.
GRANT SELECT, INSERT ON "billing_customers" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "payment_fingerprints" TO autopilot_worker;--> statement-breakpoint
ALTER TABLE "billing_customers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing_customers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "billing_customers_lookup" ON "billing_customers" FOR SELECT TO autopilot_worker USING (app_current_system_scope() IN ('billing_webhook', 'billing_sync'));--> statement-breakpoint
CREATE POLICY "billing_customers_link" ON "billing_customers" FOR INSERT TO autopilot_worker WITH CHECK ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_customer_link');--> statement-breakpoint
ALTER TABLE "payment_fingerprints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_fingerprints" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "payment_fingerprints_check" ON "payment_fingerprints" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'billing_sync');--> statement-breakpoint
CREATE POLICY "payment_fingerprints_write" ON "payment_fingerprints" FOR INSERT TO autopilot_worker WITH CHECK ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync');--> statement-breakpoint
CREATE POLICY "payment_fingerprints_update" ON "payment_fingerprints" FOR UPDATE TO autopilot_worker USING ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync') WITH CHECK ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync');--> statement-breakpoint
-- TM-BIL-02: a user's plan is written only by the billing sync, never by the app role, even with a bug.
-- subscriptions and entitlements are readable by the owner; writes need the billing_sync system scope.
DROP POLICY "subscriptions_user_isolation" ON "subscriptions";--> statement-breakpoint
CREATE POLICY "subscriptions_user_read" ON "subscriptions" FOR SELECT TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "subscriptions_billing_write" ON "subscriptions" FOR ALL TO autopilot_worker USING ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync') WITH CHECK ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync');--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "subscriptions" FROM autopilot_app;--> statement-breakpoint
ALTER TABLE "entitlements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "entitlements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "entitlements_user_read" ON "entitlements" FOR SELECT TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "entitlements_billing_write" ON "entitlements" FOR ALL TO autopilot_worker USING ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync') WITH CHECK ("user_id" = app_current_user_id() AND app_current_system_scope() = 'billing_sync');--> statement-breakpoint
GRANT SELECT ON "entitlements" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "entitlements" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "plan_key", "catalog_version", "daily_cap", "weekly_cap", "voice_minutes_month", "agent_drafts_week", "source", "computed_at", "created_at", "updated_at") ON "entitlements" TO autopilot_analytics;--> statement-breakpoint
CREATE POLICY "entitlements_analytics_read" ON "entitlements" FOR SELECT TO autopilot_analytics USING (true);--> statement-breakpoint
GRANT SELECT ("price_lookup_key", "stripe_status", "cancel_at_period_end", "period_end", "blocked_reason", "synced_at") ON "subscriptions" TO autopilot_analytics;--> statement-breakpoint
-- Classification comments (docs/security/register/classification.py).
COMMENT ON TABLE "billing_customers" IS 'owner=system item=T-508';--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."stripe_customer_id" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "billing_customers"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "entitlements" IS 'owner=user item=T-508';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."plan_key" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."catalog_version" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."daily_cap" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."weekly_cap" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."voice_minutes_month" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."agent_drafts_week" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."source" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."computed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "entitlements"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON TABLE "payment_fingerprints" IS 'owner=system item=T-508';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."fingerprint_hmac" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."stripe_subscription_id" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."active" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "payment_fingerprints"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."price_lookup_key" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."stripe_status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."cancel_at_period_end" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."period_end" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."fingerprint_hmac" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."blocked_reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "subscriptions"."synced_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."stripe_created" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."customer_id" IS 'class=S2 flags=';--> statement-breakpoint
COMMENT ON COLUMN "stripe_webhook_events"."attempts" IS 'class=S0 flags=';
