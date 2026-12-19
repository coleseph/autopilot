-- T-412 (review screen, production data): expand-only. New user-owned table application_drafts, RLS in the same migration.
CREATE TABLE "application_drafts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"resume" jsonb NOT NULL,
	"cover_letter" jsonb,
	"field_labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_drafts_application_key" ON "application_drafts" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "application_drafts_user_idx" ON "application_drafts" USING btree ("user_id");--> statement-breakpoint
-- T-412 security layer, matching 0002's generated pattern.
CREATE TRIGGER "application_drafts_set_updated_at" BEFORE UPDATE ON "application_drafts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "application_drafts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "application_drafts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "application_drafts_user_isolation" ON "application_drafts" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "application_drafts" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "application_id", "prompt_version", "created_at", "updated_at") ON "application_drafts" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "application_drafts" IS 'owner=user item=T-412';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."application_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."resume" IS 'class=S2 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."cover_letter" IS 'class=S2 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."field_labels" IS 'class=S1 flags=UF';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."prompt_version" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "application_drafts"."updated_at" IS 'class=S1 flags=';
