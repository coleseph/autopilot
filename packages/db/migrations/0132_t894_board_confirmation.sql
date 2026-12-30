-- T-894 (part 1): a board a user adds does not count as its company's own until it is confirmed.
-- Expand only: three nullable columns on company_boards, a new user_boards table, and a backfill of
-- confirmed_via (every board that did not come from a user is `import`; user boards stay null, so
-- they count as not confirmed at once). No column is dropped; companies.added_by_user_id stays and
-- is dropped by a later contract migration.
ALTER TABLE "company_boards" ADD COLUMN "confirmed_via" text;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "confirm_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "confirm_blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_confirmed_via_ck" CHECK ("company_boards"."confirmed_via" IS NULL OR "company_boards"."confirmed_via" IN ('import', 'domain_link', 'staff'));--> statement-breakpoint
-- Boards found by the crawler before this change are marked 'import' on purpose: they are visible today, so they stay visible; only boards found after it stay unconfirmed until an import or staff confirms them.
UPDATE "company_boards" SET "confirmed_via" = 'import' WHERE "discovered_via" IS DISTINCT FROM 'user';--> statement-breakpoint
GRANT SELECT ("confirmed_via", "confirm_checked_at", "confirm_blocked_at") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."confirmed_via" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."confirm_checked_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."confirm_blocked_at" IS 'class=S0 flags=';--> statement-breakpoint
CREATE TABLE "user_boards" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_boards_user_id_board_id_key" UNIQUE("user_id","board_id")
);
--> statement-breakpoint
ALTER TABLE "user_boards" ADD CONSTRAINT "user_boards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_boards" ADD CONSTRAINT "user_boards_board_id_company_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_boards_board_idx" ON "user_boards" USING btree ("board_id");--> statement-breakpoint
ALTER TABLE "user_boards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_boards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- A person reads their own rows; matching runs in `workflow_step` scope, which sets app.user_id.
CREATE POLICY "user_boards_user_isolation" ON "user_boards" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
-- The discovery scope reads all rows (the weekly check, the upgrade, the backfill) and writes the
-- row of the person whose request it is deciding; it never updates or deletes.
CREATE POLICY "user_boards_discovery_select" ON "user_boards" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'discovery');--> statement-breakpoint
CREATE POLICY "user_boards_discovery_insert" ON "user_boards" FOR INSERT TO autopilot_worker WITH CHECK (app_current_system_scope() = 'discovery');--> statement-breakpoint
GRANT SELECT ON "user_boards" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "user_boards" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "user_boards" IS 'owner=user item=T-894';--> statement-breakpoint
COMMENT ON COLUMN "user_boards"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "user_boards"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "user_boards"."board_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "user_boards"."created_at" IS 'class=S1 flags=';
