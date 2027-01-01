-- T-821 (docs/design/T-821.md D5, W3's condition on #855): one person moves at most a fixed number
-- of postings to the front of the detail queue in a window. This table is that person's count:
-- one row each, written only by requestPostingDetails (packages/db/src/queue.ts) in the person's
-- own transaction, so two views of one person wait for each other on this row and on nothing of
-- the crawl. Expand only. Kept 24 hours after its last change; it goes with the account.
CREATE TABLE "detail_request_windows" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"moved" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "detail_request_windows_moved_ck" CHECK ("detail_request_windows"."moved" >= 0)
);
--> statement-breakpoint
ALTER TABLE "detail_request_windows" ADD CONSTRAINT "detail_request_windows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "detail_request_windows_user_key" ON "detail_request_windows" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "detail_request_windows_set_updated_at" BEFORE UPDATE ON "detail_request_windows" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "detail_request_windows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "detail_request_windows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "detail_request_windows_user_isolation" ON "detail_request_windows" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "detail_request_windows" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, DELETE ON "detail_request_windows" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "window_start", "moved", "created_at", "updated_at") ON "detail_request_windows" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "detail_request_windows" IS 'owner=user item=T-821';--> statement-breakpoint
COMMENT ON COLUMN "detail_request_windows"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "detail_request_windows"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "detail_request_windows"."window_start" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "detail_request_windows"."moved" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "detail_request_windows"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "detail_request_windows"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
CREATE POLICY "detail_request_windows_retention_select" ON "detail_request_windows" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("detail_request_windows"."updated_at" < now() - interval '24 hours'));--> statement-breakpoint
CREATE POLICY "detail_request_windows_retention_delete" ON "detail_request_windows" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("detail_request_windows"."updated_at" < now() - interval '24 hours'));
