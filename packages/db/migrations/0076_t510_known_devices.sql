-- T-510 CO-21 (docs/design/T-510-new-device.md): browsers a user has signed in from, for the
-- new-device sign-in notice (TM-AUT-01, AB-15). device_hash is HMAC(K_device, user id and the
-- __Host-ap_device cookie id); the id itself is never stored. notified_at is NULL while a notice is
-- held back by the hourly cap. User-owned: RLS on user_id, no analytics grant. Expand only.
CREATE TABLE "known_devices" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_hash" bytea NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "known_devices_hash_len_ck" CHECK (octet_length("known_devices"."device_hash") = 32)
);
--> statement-breakpoint
ALTER TABLE "known_devices" ADD CONSTRAINT "known_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "known_devices_user_device_key" ON "known_devices" USING btree ("user_id","device_hash");--> statement-breakpoint
CREATE INDEX "known_devices_user_seen_idx" ON "known_devices" USING btree ("user_id","last_seen_at");--> statement-breakpoint
CREATE TRIGGER "known_devices_set_updated_at" BEFORE UPDATE ON "known_devices" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "known_devices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "known_devices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "known_devices_user_isolation" ON "known_devices" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "known_devices_retention_select" ON "known_devices" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("known_devices"."last_seen_at" < now() - interval '400 days'));--> statement-breakpoint
CREATE POLICY "known_devices_retention_delete" ON "known_devices" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("known_devices"."last_seen_at" < now() - interval '400 days'));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "known_devices" TO autopilot_app, autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "known_devices" IS 'owner=user item=T-510';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."device_hash" IS 'class=S1 flags=H';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."first_seen_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."last_seen_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."notified_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "known_devices"."updated_at" IS 'class=S1 flags=';
