-- T-1017 (docs/plan/08, AC 3): the test message. The person presses "Send a test"; we send one message to their
-- +jobs address through the notification path. When the forwarded copy arrives, the page says "works".
-- The message carries a one-time mark; only its hash is kept. Expand only.
ALTER TABLE "mail_setups" ADD COLUMN "test_hash" text;
--> statement-breakpoint
ALTER TABLE "mail_setups" ADD COLUMN "test_sent_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "mail_setups" ADD COLUMN "test_seen_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "mail_setups" ADD CONSTRAINT "mail_setups_test_ck" CHECK (("test_hash" is null) = ("test_sent_at" is null) and ("test_seen_at" is null or "test_sent_at" is not null));
--> statement-breakpoint
GRANT UPDATE ("test_hash", "test_sent_at", "test_seen_at") ON "mail_setups" TO autopilot_app;
--> statement-breakpoint
GRANT UPDATE ("test_seen_at") ON "mail_setups" TO autopilot_mail;
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."test_hash" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."test_sent_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "mail_setups"."test_seen_at" IS 'class=S1 flags=';
