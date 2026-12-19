-- T-410 needs-you queue: expand-only. Links an item to the form field it asks about (field items) or to
-- the durable workflow waiting on it (application items), and records how it was resolved.
ALTER TABLE "needs_you_items" ADD COLUMN "field_signature" text;--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD COLUMN "intent_key" text;--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD COLUMN "resolution_kind" text;--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD CONSTRAINT "needs_you_items_kind_ck" CHECK ("needs_you_items"."kind" in ('field', 'application'));--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD CONSTRAINT "needs_you_items_field_ck" CHECK ("needs_you_items"."kind" <> 'field' or "needs_you_items"."field_signature" is not null);--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD CONSTRAINT "needs_you_items_resolution_kind_ck" CHECK ("needs_you_items"."resolution_kind" in ('answered_saved', 'answered_once', 'done', 'withdrawn'));--> statement-breakpoint
ALTER TABLE "needs_you_items" ADD CONSTRAINT "needs_you_items_resolved_ck" CHECK (("needs_you_items"."resolved_at" is null) = ("needs_you_items"."resolution_kind" is null));--> statement-breakpoint
CREATE UNIQUE INDEX "needs_you_items_open_field_key" ON "needs_you_items" USING btree ("application_id","field_signature") WHERE resolved_at is null and kind = 'field';--> statement-breakpoint
CREATE UNIQUE INDEX "needs_you_items_open_application_key" ON "needs_you_items" USING btree ("application_id") WHERE resolved_at is null and kind = 'application';--> statement-breakpoint
GRANT SELECT ("field_signature", "intent_key", "workflow_id", "resolution_kind") ON "needs_you_items" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."field_signature" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."intent_key" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."workflow_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "needs_you_items"."resolution_kind" IS 'class=S1 flags=';
