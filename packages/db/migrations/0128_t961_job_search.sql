-- T-961 part 2 (docs/design/T-961.md D4, section 3, migration B): one search row per open role, a
-- materialised read model kept by the writers. Expand-only: one nullable column on jobs, a new
-- table and a sequence; nothing reads them until part 3. Global (no user data), so no user RLS
-- policy: the worker writes, the app reads, and the employer role gets nothing.
--
--   * jobs.content_changed_at: set only when the text or facts of a posting change (the crawl upsert,
--     a reopen, enrichment, dedupe), never by a crawl touch. The reconcile sweeper compares it.
--   * job_search.indexed_seq: taken once, when the role's row is first created, and never bumped.
ALTER TABLE "jobs" ADD COLUMN "content_changed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "jobs_content_changed_idx" ON "jobs" ("content_changed_at") WHERE "role_id" IS NOT NULL;--> statement-breakpoint
CREATE SEQUENCE "job_search_seq" AS bigint;--> statement-breakpoint
CREATE TABLE "job_search" (
	"role_id" uuid PRIMARY KEY NOT NULL,
	"primary_job_id" uuid NOT NULL,
	"company_id" uuid,
	"doc" tsvector NOT NULL,
	"title_id" uuid,
	"seniority" text,
	"remote_type" text,
	"remote_countries" text[] DEFAULT '{}' NOT NULL,
	"pay_min_annual" integer,
	"pay_max_annual" integer,
	"pay_currency" text,
	"place_ids" uuid[] DEFAULT '{}' NOT NULL,
	"countries" text[] DEFAULT '{}' NOT NULL,
	"source_tiers" text[] DEFAULT '{}' NOT NULL,
	"source_keys" text[] DEFAULT '{}' NOT NULL,
	"first_listed_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone,
	"sponsorship" text NOT NULL,
	"ghost_score" double precision,
	"content_hash" text NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"indexed_seq" bigint DEFAULT nextval('job_search_seq') NOT NULL,
	CONSTRAINT "job_search_remote_type_ck" CHECK ("remote_type" IS NULL OR "remote_type" IN ('onsite', 'hybrid', 'remote')),
	CONSTRAINT "job_search_sponsorship_ck" CHECK ("sponsorship" IN ('stated_yes', 'stated_no', 'unknown'))
);--> statement-breakpoint
ALTER TABLE "job_search" ADD CONSTRAINT "job_search_role_id_job_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "job_roles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "job_search" ADD CONSTRAINT "job_search_primary_job_id_jobs_id_fk" FOREIGN KEY ("primary_job_id") REFERENCES "jobs"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX "job_search_doc_idx" ON "job_search" USING gin ("doc");--> statement-breakpoint
CREATE INDEX "job_search_place_ids_idx" ON "job_search" USING gin ("place_ids");--> statement-breakpoint
CREATE INDEX "job_search_source_tiers_idx" ON "job_search" USING gin ("source_tiers");--> statement-breakpoint
CREATE INDEX "job_search_countries_idx" ON "job_search" USING gin ("countries");--> statement-breakpoint
CREATE INDEX "job_search_listed_idx" ON "job_search" ("first_listed_at" DESC, "role_id");--> statement-breakpoint
CREATE INDEX "job_search_pay_idx" ON "job_search" ("pay_min_annual");--> statement-breakpoint
CREATE INDEX "job_search_seniority_idx" ON "job_search" ("seniority");--> statement-breakpoint
CREATE INDEX "job_search_company_idx" ON "job_search" ("company_id");--> statement-breakpoint
CREATE INDEX "job_search_title_idx" ON "job_search" ("title_id");--> statement-breakpoint
CREATE INDEX "job_search_primary_job_idx" ON "job_search" ("primary_job_id");--> statement-breakpoint
GRANT USAGE ON SEQUENCE "job_search_seq" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ON "job_search" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_search" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("role_id", "primary_job_id", "company_id", "doc", "title_id", "seniority", "remote_type", "remote_countries", "pay_min_annual", "pay_max_annual", "pay_currency", "place_ids", "countries", "source_tiers", "source_keys", "first_listed_at", "last_seen_at", "sponsorship", "ghost_score", "content_hash", "refreshed_at", "indexed_seq") ON "job_search" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("content_changed_at") ON "jobs" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "jobs"."content_changed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."primary_job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."company_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."doc" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."title_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."seniority" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."remote_type" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."remote_countries" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."pay_min_annual" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."pay_max_annual" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."pay_currency" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."place_ids" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."countries" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."source_tiers" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."source_keys" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."first_listed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."last_seen_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."sponsorship" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."ghost_score" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."content_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."refreshed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_search"."indexed_seq" IS 'class=S0 flags=';
