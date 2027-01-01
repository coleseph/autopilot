-- T-1016 part 2a (docs/design/T-1016.md section 3): what forwarding a reply needs to remember.
-- Expand only. Columns and two tables; the forwarder's own role and its two functions come with the
-- forwarder. Every row is a person's, under the same RLS as inbound_messages.
--
-- - inbound_messages: whether the sender was verified, whether SES marked it spam, and in what form it
--   goes on ('whole' or 'text'); the state 'forwarded'; the held reasons 'rejection' (waits for the
--   summary) and 'refused' (the mailbox said no). A forwarded row keeps object_key until the object is
--   gone, so a stop half way is finished by the hourly clean-up; then the key is cleared.
-- - mail_forwards: how the sending of one message stands (tries, SES's word, the person's release).
-- - mail_destinations: the mailbox we send to, as a keyed hash, and why forwarding stopped, if it did.
-- - user_settings.rejection_mail: whether rejections are forwarded or wait for the summary.
ALTER TABLE "inbound_messages" ADD COLUMN "sender_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "marked_spam" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "form" text DEFAULT 'whole' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_form_ck" CHECK ("form" in ('whole', 'text'));--> statement-breakpoint
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_state_ck";--> statement-breakpoint
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_held_ck";--> statement-breakpoint
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_object_ck";--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_state_ck" CHECK ("state" in ('sorted', 'waiting', 'held', 'deleted', 'forwarded'));--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_held_ck" CHECK (("state" in ('held', 'deleted')) = ("held_reason" is not null) and "held_reason" in ('spam', 'virus', 'old_address', 'too_many', 'one_sender', 'unhandled', 'rejection', 'refused'));--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_object_ck" CHECK (("state" = 'sorted') = ("object_key" is null) or "state" = 'forwarded');--> statement-breakpoint
GRANT UPDATE ("sender_verified", "marked_spam", "form") ON "inbound_messages" TO autopilot_mail;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "rejection_mail" text DEFAULT 'forward' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_rejection_mail_ck" CHECK ("rejection_mail" in ('forward', 'summary'));--> statement-breakpoint
GRANT SELECT ("rejection_mail") ON "user_settings" TO autopilot_analytics;--> statement-breakpoint
CREATE TABLE "mail_forwards" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"delayed_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"last_result" text,
	"released_at" timestamp with time zone,
	"released_from" text,
	"text_wanted_at" timestamp with time zone,
	"text_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_forwards_tries_ck" CHECK ("tries" >= 0),
	CONSTRAINT "mail_forwards_result_ck" CHECK ("last_result" is null or "last_result" in ('bounced', 'soft_bounced', 'complained', 'rejected_form', 'rejected_virus', 'refused_address', 'no_word')),
	CONSTRAINT "mail_forwards_released_ck" CHECK ("released_from" is null or "released_from" in ('rejection', 'spam', 'virus', 'one_sender', 'too_many', 'refused', 'unhandled'))
);--> statement-breakpoint
ALTER TABLE "mail_forwards" ADD CONSTRAINT "mail_forwards_message_id_inbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."inbound_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_forwards" ADD CONSTRAINT "mail_forwards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_forwards_due_idx" ON "mail_forwards" USING btree ("next_try_at") WHERE "delivered_at" IS NULL;--> statement-breakpoint
CREATE INDEX "mail_forwards_user_idx" ON "mail_forwards" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "mail_forwards_set_updated_at" BEFORE UPDATE ON "mail_forwards" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "mail_forwards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_forwards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "mail_forwards_user_isolation" ON "mail_forwards" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT ON "mail_forwards" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "mail_forwards" TO autopilot_worker;--> statement-breakpoint
CREATE TABLE "mail_destinations" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"mailbox_hash" bytea NOT NULL,
	"refusals" integer DEFAULT 0 NOT NULL,
	"paused_at" timestamp with time zone,
	"pause_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_destinations_hash_ck" CHECK (octet_length("mailbox_hash") = 32),
	CONSTRAINT "mail_destinations_refusals_ck" CHECK ("refusals" >= 0),
	CONSTRAINT "mail_destinations_pause_ck" CHECK (("paused_at" is null) = ("pause_reason" is null) and ("pause_reason" is null or "pause_reason" in ('refused', 'complaint')))
);--> statement-breakpoint
ALTER TABLE "mail_destinations" ADD CONSTRAINT "mail_destinations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TRIGGER "mail_destinations_set_updated_at" BEFORE UPDATE ON "mail_destinations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "mail_destinations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_destinations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "mail_destinations_user_isolation" ON "mail_destinations" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT ON "mail_destinations" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "mail_destinations" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "mail_forwards" IS 'owner=user item=T-1016';--> statement-breakpoint
COMMENT ON TABLE "mail_destinations" IS 'owner=user item=T-1016';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."message_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."tries" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."next_try_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."lease_until" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."accepted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."delayed_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."delivered_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."last_result" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."released_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."released_from" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."text_wanted_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."text_key" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_forwards"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."mailbox_hash" IS 'class=S2 flags=H';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."refusals" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."paused_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."pause_reason" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_destinations"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."sender_verified" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."marked_spam" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."form" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_settings"."rejection_mail" IS 'class=S1 flags=';
