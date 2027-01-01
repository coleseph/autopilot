-- T-1015 part 2 (docs/design/T-1013.md section 5): the 7-day readable copy of a way 1 reply.
-- Expand only. The text itself is in a bucket of its own under a key of its own; the row holds the
-- wrapped per-message key, the object name and when the copy was made. RLS of inbound_messages
-- (0158) already limits every row to its owner. The sorter (autopilot_mail) may write these three
-- columns and never read the key; the person's own session (autopilot_app) reads them; the
-- hourly clean-up (autopilot_worker) clears them with the object.
ALTER TABLE "inbound_messages" ADD COLUMN "wrapped_key" bytea;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "copy_object" text;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "copy_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_copy_ck" CHECK (("wrapped_key" is null) = ("copy_object" is null) and ("copy_object" is null) = ("copy_at" is null));--> statement-breakpoint
GRANT UPDATE ("wrapped_key", "copy_object", "copy_at") ON "inbound_messages" TO autopilot_mail;--> statement-breakpoint
GRANT UPDATE ("wrapped_key", "copy_object", "copy_at") ON "inbound_messages" TO autopilot_worker;
