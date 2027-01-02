CREATE TABLE "public_companies" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"domain" text,
	"open_role_count" integer DEFAULT 0 NOT NULL,
	"taken_down" boolean DEFAULT false NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "public_companies_count_ck" CHECK ("public_companies"."open_role_count" between 0 and 1000)
);
--> statement-breakpoint
CREATE TABLE "public_roles" (
	"role_id" uuid PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"moved_to" uuid,
	"closed_at" timestamp with time zone,
	"tier" text,
	"primary_job_id" uuid,
	"title" text,
	"company_id" uuid,
	"company_name" text,
	"locations" text[] DEFAULT '{}' NOT NULL,
	"place_ids" uuid[] DEFAULT '{}' NOT NULL,
	"remote_type" text,
	"remote_countries" text[] DEFAULT '{}' NOT NULL,
	"pay_min" bigint,
	"pay_max" bigint,
	"pay_currency" text,
	"seniority" text,
	"sponsorship" text,
	"first_listed_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"skills" text[] DEFAULT '{}' NOT NULL,
	"summary" text,
	"description" text,
	"postings" jsonb DEFAULT '[]' NOT NULL,
	"ghost_high" boolean DEFAULT false NOT NULL,
	"flagged" boolean DEFAULT false NOT NULL,
	"taken_down" boolean DEFAULT false NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "public_roles_state_ck" CHECK ("public_roles"."state" in ('open', 'closed', 'moved', 'gone')),
	CONSTRAINT "public_roles_description_tier_ck" CHECK ("public_roles"."description" is null or "public_roles"."tier" in ('employer_posted', 'employer_claimed')),
	CONSTRAINT "public_roles_tier_ck" CHECK ("public_roles"."tier" is null or "public_roles"."tier" in ('employer_posted', 'employer_claimed', 'company_site', 'job_board'))
);
--> statement-breakpoint
CREATE TABLE "public_takedowns" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"requested_via" text NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_at" timestamp with time zone,
	"lifted_by" uuid,
	CONSTRAINT "public_takedowns_kind_ck" CHECK ("public_takedowns"."subject_kind" in ('role', 'company')),
	CONSTRAINT "public_takedowns_reason_ck" CHECK ("public_takedowns"."reason" in ('employer_request', 'legal', 'inaccurate', 'abuse', 'other')),
	CONSTRAINT "public_takedowns_via_ck" CHECK ("public_takedowns"."requested_via" in ('email', 'employer_app', 'staff')),
	CONSTRAINT "public_takedowns_note_ck" CHECK ("public_takedowns"."note" is null or char_length("public_takedowns"."note") <= 500),
	CONSTRAINT "public_takedowns_lifted_ck" CHECK (("public_takedowns"."lifted_at" is null) = ("public_takedowns"."lifted_by" is null))
);
--> statement-breakpoint
ALTER TABLE "public_roles" ADD CONSTRAINT "public_roles_role_id_job_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."job_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "public_roles_state_idx" ON "public_roles" USING btree ("state","role_id");--> statement-breakpoint
CREATE INDEX "public_roles_company_idx" ON "public_roles" USING btree ("company_id") WHERE "public_roles"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "public_takedowns_active_uq" ON "public_takedowns" USING btree ("subject_kind","subject_id") WHERE "public_takedowns"."lifted_at" is null;
--> statement-breakpoint
-- T-964 part 1 (docs/design/T-964.md D3, D8): the public projection, its three views and the role
-- that can read only those views. Expand only; nothing reads any of it until part 2.
--
-- Writers: refreshRoleSearch (worker, system scope `discovery`) keeps public_roles and
-- public_companies; a trigger on posting_report_flags keeps public_roles.flagged (the same pattern
-- as start_roles.hidden, 0144, instead of replacing the 0075/0085 functions: same transaction, same
-- effect, and those migrations stay untouched). public_takedowns has no writer yet: the two support
-- definer functions and their audit policy come with the admin part (T-964 part 4), and until then
-- the refresh reads it for `taken_down`.
GRANT SELECT, INSERT, UPDATE, DELETE ON "public_roles" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "public_companies" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("subject_kind", "subject_id", "lifted_at") ON "public_takedowns" TO autopilot_worker;--> statement-breakpoint
-- The match insert (the worker, and the app role in suites) checks that a role or company is not taken down. Never the note (S1).
GRANT SELECT ("subject_kind", "subject_id", "lifted_at") ON "public_takedowns" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("role_id", "flagged"), UPDATE ("flagged") ON "public_roles" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION public_roles_follow_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  the_role uuid;
BEGIN
  SELECT "role_id" INTO the_role FROM "jobs" WHERE "id" = COALESCE(NEW."job_id", OLD."job_id");
  IF the_role IS NOT NULL THEN
    UPDATE "public_roles" SET "flagged" = start_role_is_hidden(the_role)
     WHERE "role_id" = the_role AND "flagged" IS DISTINCT FROM start_role_is_hidden(the_role);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "posting_report_flags_public_roles" AFTER INSERT OR UPDATE OR DELETE ON "posting_report_flags"
  FOR EACH ROW EXECUTE FUNCTION public_roles_follow_flag();--> statement-breakpoint
-- The three views. Each reads only the projection tables (both `system` in TABLE_OWNERS). A row
-- that is flagged or taken down shows as `gone` with no fact column; a crawled row never shows a
-- description, whatever a writer stored (the check on the table is the third layer).
CREATE VIEW "public_role_pages" AS
SELECT r."role_id",
       CASE WHEN r."flagged" OR r."taken_down" THEN 'gone' ELSE r."state" END AS "state",
       CASE WHEN r."state" = 'moved' AND NOT r."flagged" AND NOT r."taken_down" THEN r."moved_to" END AS "moved_to",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."closed_at" END AS "closed_at",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."tier" END AS "tier",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."title" END AS "title",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."company_id" END AS "company_id",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."company_name" END AS "company_name",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."locations" END AS "locations",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."remote_type" END AS "remote_type",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."remote_countries" END AS "remote_countries",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."pay_min" END AS "pay_min",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."pay_max" END AS "pay_max",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."pay_currency" END AS "pay_currency",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."seniority" END AS "seniority",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."sponsorship" END AS "sponsorship",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."first_listed_at" END AS "first_listed_at",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."last_seen_at" END AS "last_seen_at",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."skills" END AS "skills",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."summary" END AS "summary",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down"
             AND r."tier" IN ('employer_posted', 'employer_claimed') THEN r."description" END AS "description",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."postings" END AS "postings",
       CASE WHEN r."state" IN ('open', 'closed') AND NOT r."flagged" AND NOT r."taken_down" THEN r."ghost_high" END AS "ghost_high",
       r."refreshed_at"
  FROM "public_roles" r;--> statement-breakpoint
CREATE VIEW "public_company_pages" AS
SELECT c."company_id", c."name", c."slug", c."domain", c."open_role_count", c."refreshed_at"
  FROM "public_companies" c
 WHERE NOT c."taken_down" AND c."open_role_count" > 0
   AND EXISTS (SELECT 1 FROM "public_roles" r WHERE r."company_id" = c."company_id" AND r."state" = 'open'
                AND NOT r."flagged" AND NOT r."taken_down");--> statement-breakpoint
CREATE VIEW "public_company_roles" AS
SELECT r."company_id", r."role_id", r."title", r."company_name", r."locations", r."remote_type",
       r."remote_countries", r."pay_min", r."pay_max", r."pay_currency", r."seniority",
       r."first_listed_at", r."summary"
  FROM "public_roles" r
 WHERE r."state" = 'open' AND NOT r."flagged" AND NOT r."taken_down" AND r."company_id" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_public') THEN
    CREATE ROLE autopilot_public NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_public_login') THEN
    CREATE ROLE autopilot_public_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT CONNECTION LIMIT 20 IN ROLE autopilot_public;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_public_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_public_login SET default_transaction_read_only = on;
--> statement-breakpoint
ALTER ROLE autopilot_public_login SET statement_timeout = '2s';
--> statement-breakpoint
ALTER ROLE autopilot_public_login SET idle_in_transaction_session_timeout = '10s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_public;
--> statement-breakpoint
GRANT SELECT ON "public_role_pages", "public_company_pages", "public_company_roles" TO autopilot_public;
--> statement-breakpoint
COMMENT ON TABLE "public_roles" IS 'owner=global item=T-964';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."role_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."state" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."moved_to" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."closed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."tier" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."primary_job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."title" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."company_name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."locations" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."place_ids" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."remote_type" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."remote_countries" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."pay_min" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."pay_max" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."pay_currency" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."seniority" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."sponsorship" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."first_listed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."last_seen_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."skills" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."summary" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."description" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."postings" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."ghost_high" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."flagged" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."taken_down" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_roles"."refreshed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "public_companies" IS 'owner=global item=T-964';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."slug" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."domain" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."open_role_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."taken_down" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_companies"."refreshed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON TABLE "public_takedowns" IS 'owner=global item=T-964';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."subject_kind" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."subject_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."requested_via" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."note" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."created_by" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."lifted_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_takedowns"."lifted_by" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON VIEW "public_role_pages" IS 'owner=global item=T-964';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."role_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."state" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."moved_to" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."closed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."tier" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."title" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."company_name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."locations" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."remote_type" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."remote_countries" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."pay_min" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."pay_max" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."pay_currency" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."seniority" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."sponsorship" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."first_listed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."last_seen_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."skills" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."summary" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."description" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."postings" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."ghost_high" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_role_pages"."refreshed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON VIEW "public_company_pages" IS 'owner=global item=T-964';--> statement-breakpoint
COMMENT ON COLUMN "public_company_pages"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_pages"."name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_pages"."slug" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_pages"."domain" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_pages"."open_role_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_pages"."refreshed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON VIEW "public_company_roles" IS 'owner=global item=T-964';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."company_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."role_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."title" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."company_name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."locations" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."remote_type" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."remote_countries" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."pay_min" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."pay_max" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."pay_currency" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."seniority" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."first_listed_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "public_company_roles"."summary" IS 'class=S0 flags=';
