-- T-604 part 9d (docs/design/T-604.md): crawl cooldown and run idempotency for the outreach agent.
-- outreach_crawls: one row per user and company, upserted after each crawl that read at least one
-- page. A company crawled for this user in the last 7 days is not crawled again (TM-INB-04 budget).
-- agent_runs.request_key: the user request's outbox key; a second start of the same request (a
-- DBOS recovery after a crash mid-run) reuses the run instead of drafting twice. Expand only.
CREATE TABLE "outreach_crawls" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"crawled_at" timestamp with time zone NOT NULL,
	"pages_read" integer NOT NULL,
	"found" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outreach_crawls_pages_ck" CHECK ("outreach_crawls"."pages_read" >= 1),
	CONSTRAINT "outreach_crawls_found_ck" CHECK ("outreach_crawls"."found" >= 0)
);
--> statement-breakpoint
ALTER TABLE "outreach_crawls" ADD CONSTRAINT "outreach_crawls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_crawls" ADD CONSTRAINT "outreach_crawls_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "outreach_crawls_user_company_key" ON "outreach_crawls" USING btree ("user_id","company_id");--> statement-breakpoint
CREATE TRIGGER "outreach_crawls_set_updated_at" BEFORE UPDATE ON "outreach_crawls" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "outreach_crawls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outreach_crawls" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "outreach_crawls_user_isolation" ON "outreach_crawls" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "outreach_crawls_retention_select" ON "outreach_crawls" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("outreach_crawls"."crawled_at" < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "outreach_crawls_retention_delete" ON "outreach_crawls" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("outreach_crawls"."crawled_at" < now() - interval '30 days'));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "outreach_crawls" TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "company_id", "crawled_at", "pages_read", "found", "created_at", "updated_at") ON "outreach_crawls" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "outreach_crawls" IS 'owner=user item=T-604';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."crawled_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."pages_read" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."found" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "outreach_crawls"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "request_key" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_request_key_ck" CHECK ("agent_runs"."request_key" IS NULL OR "agent_runs"."request_key" ~ '^[a-z_]{1,32}:[a-z_]{1,32}:[0-9a-f-]{36}:[0-9]{4}-[0-9]{2}-[0-9]{2}$');--> statement-breakpoint
CREATE UNIQUE INDEX "agent_runs_user_request_key" ON "agent_runs" USING btree ("user_id","request_key") WHERE request_key is not null;--> statement-breakpoint
GRANT SELECT ("request_key") ON "agent_runs" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "agent_runs"."request_key" IS 'class=S1 flags=';--> statement-breakpoint
SELECT app_breakglass_cover();
