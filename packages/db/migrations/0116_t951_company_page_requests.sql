-- T-951: a careers page a user asks to add. Expand only (a new table). The API records the request
-- as the user; a worker, under system scope `discovery`, claims pending rows, checks the page on the
-- crawl fetch stack and writes the outcome. The API never fetches the page.
--
-- Users: the app role reads and inserts its own rows (RLS on user_id, FORCEd); there is no update or
-- delete grant, so a user cannot change an outcome. Workers: the same isolation policy for work done
-- as the user, plus a `discovery` scope policy to claim across users; UPDATE only on the outcome
-- columns, so a worker cannot rewrite what the user asked for.
CREATE TABLE "company_page_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"company" text NOT NULL,
	"url" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"decided_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_page_requests_state_ck" CHECK ("company_page_requests"."state" in ('pending', 'added', 'exists', 'rejected')),
	CONSTRAINT "company_page_requests_reason_ck" CHECK ("company_page_requests"."reason" is null or "company_page_requests"."reason" in ('limit', 'invalid_url', 'aggregator', 'not_a_board', 'robots', 'unreachable', 'no_jobs')),
	CONSTRAINT "company_page_requests_decided_ck" CHECK (("company_page_requests"."state" = 'pending') = ("company_page_requests"."decided_at" is null) and ("company_page_requests"."state" = 'rejected') = ("company_page_requests"."reason" is not null)),
	CONSTRAINT "company_page_requests_len_ck" CHECK (char_length("company_page_requests"."company") between 1 and 200 and char_length("company_page_requests"."url") between 1 and 2000)
);
--> statement-breakpoint
ALTER TABLE "company_page_requests" ADD CONSTRAINT "company_page_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "company_page_requests_user_idx" ON "company_page_requests" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "company_page_requests_pending_idx" ON "company_page_requests" USING btree ("created_at") WHERE "company_page_requests"."state" = 'pending';--> statement-breakpoint
CREATE TRIGGER "company_page_requests_set_updated_at" BEFORE UPDATE ON "company_page_requests" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "company_page_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "company_page_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- App role: one policy. It can read its own rows and insert only a request (pending) or a refusal
-- at once (rejected), never an outcome of its own ('added'); it has no UPDATE or DELETE grant.
CREATE POLICY "company_page_requests_user_isolation" ON "company_page_requests" FOR ALL TO autopilot_app USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id() AND "state" IN ('pending', 'rejected'));--> statement-breakpoint
-- Worker role: read and update (never insert or delete) as the owner, or across users under the
-- `discovery` scope. Deletion is only the retention policies below.
CREATE POLICY "company_page_requests_worker_owner_select" ON "company_page_requests" FOR SELECT TO autopilot_worker USING ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "company_page_requests_worker_owner_update" ON "company_page_requests" FOR UPDATE TO autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "company_page_requests_discovery_select" ON "company_page_requests" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'discovery');--> statement-breakpoint
CREATE POLICY "company_page_requests_discovery_update" ON "company_page_requests" FOR UPDATE TO autopilot_worker USING (app_current_system_scope() = 'discovery') WITH CHECK (app_current_system_scope() = 'discovery');--> statement-breakpoint
CREATE POLICY "company_page_requests_retention_select" ON "company_page_requests" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("company_page_requests"."decided_at" < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "company_page_requests_retention_delete" ON "company_page_requests" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("company_page_requests"."decided_at" < now() - interval '30 days'));--> statement-breakpoint
GRANT SELECT ON "company_page_requests" TO autopilot_app;--> statement-breakpoint
GRANT INSERT ("user_id", "company", "url", "state", "reason", "decided_at") ON "company_page_requests" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, DELETE ON "company_page_requests" TO autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("state", "reason", "decided_at", "claimed_at") ON "company_page_requests" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "company_page_requests" IS 'owner=user item=T-951';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."company" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."url" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."reason" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."decided_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."claimed_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_page_requests"."updated_at" IS 'class=S1 flags=';
