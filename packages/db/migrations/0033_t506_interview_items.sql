-- T-506 interview action queue: expand-only. interview_items gains the scheduled time, the
-- thank-you mark, the scheduling provider and whether the sender passed authentication (T-502).
-- `deadline_at` already holds the reply-by time. One item per interview-request email.
ALTER TABLE "interview_items" ADD COLUMN "scheduled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interview_items" ADD COLUMN "thank_you_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interview_items" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "interview_items" ADD COLUMN "sender_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "interview_items" ADD CONSTRAINT "interview_items_status_ck" CHECK ("interview_items"."status" in ('to_schedule', 'scheduled', 'done', 'dismissed'));--> statement-breakpoint
ALTER TABLE "interview_items" ADD CONSTRAINT "interview_items_provider_ck" CHECK ("interview_items"."provider" is null or "interview_items"."provider" in ('calendly', 'goodtime', 'greenhouse', 'other'));--> statement-breakpoint
CREATE UNIQUE INDEX "interview_items_user_event_key" ON "interview_items" USING btree ("user_id","email_event_id") WHERE email_event_id is not null;--> statement-breakpoint
GRANT SELECT ("scheduled_at", "thank_you_sent_at", "provider", "sender_verified") ON "interview_items" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."scheduled_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."thank_you_sent_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."provider" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "interview_items"."sender_verified" IS 'class=S1 flags=';
