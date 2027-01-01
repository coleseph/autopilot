-- T-1017 (docs/design/T-1013.md section 8): Gmail's confirmation of a forwarding address, shown once. A set-up
-- is open for 30 minutes and holds, at most, the code that Gmail sent for it, sealed under a key of its own
-- (enc_code, with its wrapped data key). The sorter writes it once; the API hands it to the person who started
-- the set-up, once, and the row then holds no code. Nothing here is a link, an address or a sender.
-- Expand only. The table belongs to a person and has its policy in this migration.
CREATE TABLE "mail_setups" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"mail_address_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"enc_code" bytea,
	"wrapped_key" bytea,
	"code_at" timestamp with time zone,
	"shown_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_setups_code_ck" CHECK (("enc_code" is null) = ("wrapped_key" is null) and (("enc_code" is null) or ("code_at" is not null))),
	CONSTRAINT "mail_setups_shown_ck" CHECK ("shown_at" is null or "enc_code" is null)
);
--> statement-breakpoint
ALTER TABLE "mail_setups" ADD CONSTRAINT "mail_setups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mail_setups" ADD CONSTRAINT "mail_setups_mail_address_id_fk" FOREIGN KEY ("mail_address_id") REFERENCES "public"."mail_addresses"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "mail_setups_user_idx" ON "mail_setups" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "mail_setups_address_idx" ON "mail_setups" USING btree ("mail_address_id");
--> statement-breakpoint
CREATE TRIGGER "mail_setups_set_updated_at" BEFORE UPDATE ON "mail_setups" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
ALTER TABLE "mail_setups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_setups" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "mail_setups_user_isolation" ON "mail_setups" FOR ALL TO autopilot_app, autopilot_worker, autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "mail_setups" TO autopilot_app;
--> statement-breakpoint
GRANT UPDATE ("enc_code", "wrapped_key", "shown_at") ON "mail_setups" TO autopilot_app;
--> statement-breakpoint
-- The clean-up of ended set-ups.
GRANT SELECT, DELETE ON "mail_setups" TO autopilot_worker;
--> statement-breakpoint
-- The sorter looks for the open set-up of an address and writes the sealed code, once.
GRANT SELECT ON "mail_setups" TO autopilot_mail;
--> statement-breakpoint
GRANT UPDATE ("enc_code", "wrapped_key", "code_at") ON "mail_setups" TO autopilot_mail;
--> statement-breakpoint
CREATE POLICY "mail_setups_retention_select" ON "mail_setups" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("mail_setups"."created_at" < now() - interval '1 days'));
--> statement-breakpoint
CREATE POLICY "mail_setups_retention_delete" ON "mail_setups" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("mail_setups"."created_at" < now() - interval '1 days'));
--> statement-breakpoint
COMMENT ON TABLE "mail_setups" IS 'owner=user item=T-1017';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."mail_address_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."expires_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."enc_code" IS 'class=S2 flags=EN';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."wrapped_key" IS 'class=S2 flags=K';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."code_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."shown_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."updated_at" IS 'class=S1 flags=';
