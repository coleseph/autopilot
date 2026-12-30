-- T-968 part 2 (docs/design/T-968.md sections 6 and 9): the employer's jobs, their application forms
-- and form versions, the voluntary self-ID answers and their counts, and the listing worker's role.
-- Expand only: new roles, tables, functions and policies, and two CHECKs that gain one value each.
--
-- Review conditions held here (#779):
-- - Versions are append-only (D8, AC 3). Only employer_publish_job writes one, and it moves the
--   job's live pointer in the same statement. The publish cap (20 per organisation per 24 hours) is
--   counted here, after the membership and role checks, under a per-organisation lock.
-- - Publishing needs a verified organisation and a pay range: the CHECK employer_jobs_pay_listed_ck
--   refuses `checking` or `listed` without one (AC 4, database half).
-- - The employer role writes job text and pay only. Status, the live pointer, the listed job id and
--   the hold codes have no employer grant; viewers write nothing (RESTRICTIVE policies, D14).
--   An edit of a listed job's text or pay sends it back to `checking`, so unchecked text never
--   stays listed.
-- - Self-ID answers are stored only as per-job tallies, never as rows about a person, and no role
--   holds a grant on them. The employer reads
--   only employer_self_id_counts: one breakdown per question, never crossed; cells below 10 are
--   hidden, and when any cell is hidden at least two are, holding at least 10 answers together
--   (complementary suppression); a cell that moved by 1 to 9 since it was last shown is hidden the
--   same way; a question with fewer than 10 answers outside its largest cell, overall or among
--   the answers since the last snapshot, is hidden whole (homogeneity); no per-question total.
--   The counts come from a snapshot taken at most once a week, and only after at least 10 new
--   answers.
-- - autopilot_listing (the T-968 listing worker, D11) reads checking and listed jobs and their live
--   versions, column by column, and holds no write grant. Its writes come with part 4, through
--   definer functions only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_listing') THEN
    CREATE ROLE autopilot_listing NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_listing_login') THEN
    CREATE ROLE autopilot_listing_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_listing;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_listing_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_listing_login SET statement_timeout = '30s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_listing;
--> statement-breakpoint
-- D11: the compiled in-app form goes into form_schemas as source `native`; pay the employer typed
-- is comp_source `employer`. Old code never writes either value, so it still passes.
ALTER TABLE "form_schemas" DROP CONSTRAINT "form_schemas_source_ck";--> statement-breakpoint
ALTER TABLE "form_schemas" ADD CONSTRAINT "form_schemas_source_ck" CHECK ("form_schemas"."source" in ('api', 'dom', 'native'));--> statement-breakpoint
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_comp_source_ck";--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_comp_source_ck" CHECK ("jobs"."comp_source" in ('ats', 'text', 'employer'));--> statement-breakpoint
CREATE TABLE "employer_jobs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"place_ids" uuid[] DEFAULT '{}' NOT NULL,
	"remote_policy" text DEFAULT 'onsite' NOT NULL,
	"remote_countries" text[] DEFAULT '{}' NOT NULL,
	"pay_min" numeric(12, 2),
	"pay_max" numeric(12, 2),
	"pay_currency" text,
	"pay_period" text,
	"pay_min_annual" numeric(14, 2) GENERATED ALWAYS AS ("pay_min" * CASE "pay_period" WHEN 'hour' THEN 2080 WHEN 'month' THEN 12 WHEN 'year' THEN 1 END) STORED,
	"pay_max_annual" numeric(14, 2) GENERATED ALWAYS AS ("pay_max" * CASE "pay_period" WHEN 'hour' THEN 2080 WHEN 'month' THEN 12 WHEN 'year' THEN 1 END) STORED,
	"closing_at" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"hold_codes" text[] DEFAULT '{}' NOT NULL,
	"live_form_version_id" uuid,
	"job_id" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"checked_register_version" integer,
	"checked_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_jobs_id_org_key" UNIQUE ("id", "org_id"),
	CONSTRAINT "employer_jobs_title_ck" CHECK (length("title") BETWEEN 1 AND 200),
	CONSTRAINT "employer_jobs_description_ck" CHECK (length("description") <= 20000),
	CONSTRAINT "employer_jobs_places_ck" CHECK (cardinality("place_ids") <= 50),
	CONSTRAINT "employer_jobs_remote_ck" CHECK ("remote_policy" IN ('onsite', 'hybrid', 'remote')),
	CONSTRAINT "employer_jobs_countries_ck" CHECK (cardinality("remote_countries") <= 250 AND array_to_string("remote_countries", ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
	CONSTRAINT "employer_jobs_pay_ck" CHECK (
		("pay_min" IS NULL AND "pay_max" IS NULL AND "pay_currency" IS NULL AND "pay_period" IS NULL)
		OR ("pay_min" IS NOT NULL AND "pay_max" IS NOT NULL AND "pay_currency" IS NOT NULL AND "pay_period" IS NOT NULL
		    AND "pay_min" > 0 AND "pay_max" >= "pay_min" AND "pay_currency" ~ '^[A-Z]{3}$' AND "pay_period" IN ('hour', 'month', 'year'))),
	CONSTRAINT "employer_jobs_pay_listed_ck" CHECK ("status" NOT IN ('checking', 'listed') OR "pay_min" IS NOT NULL),
	CONSTRAINT "employer_jobs_status_ck" CHECK ("status" IN ('draft', 'checking', 'listed', 'held', 'closed')),
	CONSTRAINT "employer_jobs_form_ck" CHECK ("status" = 'draft' OR "live_form_version_id" IS NOT NULL),
	CONSTRAINT "employer_jobs_listed_ck" CHECK ("status" <> 'listed' OR "job_id" IS NOT NULL),
	CONSTRAINT "employer_jobs_hold_ck" CHECK (("status" = 'held') = (cardinality("hold_codes") > 0) AND array_to_string("hold_codes", ',') ~ '^([a-z][a-z0-9_]{0,40}(,[a-z][a-z0-9_]{0,40})*)?$'),
	CONSTRAINT "employer_jobs_closed_ck" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL)),
	CONSTRAINT "employer_jobs_revision_ck" CHECK ("revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "employer_form_drafts" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"draft" jsonb NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_form_drafts_draft_ck" CHECK (jsonb_typeof("draft") = 'object' AND pg_column_size("draft") <= 262144)
);
--> statement-breakpoint
CREATE TABLE "employer_form_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"job_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"schema" jsonb NOT NULL,
	"self_id_block" text,
	"content_hash" text NOT NULL,
	"certifies" boolean NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_form_versions_job_n_key" UNIQUE ("job_id", "n"),
	CONSTRAINT "employer_form_versions_id_job_key" UNIQUE ("id", "job_id"),
	CONSTRAINT "employer_form_versions_n_ck" CHECK ("n" >= 1),
	CONSTRAINT "employer_form_versions_schema_ck" CHECK (jsonb_typeof("schema") = 'object' AND "schema" ->> 'ats' = 'autopilot' AND "schema" ->> 'source' = 'native' AND pg_column_size("schema") <= 262144),
	CONSTRAINT "employer_form_versions_block_ck" CHECK ("self_id_block" IS NULL OR "self_id_block" ~ '^[a-z]{2}-[0-9]{4}-[0-9]{1,3}$'),
	CONSTRAINT "employer_form_versions_hash_ck" CHECK ("content_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
-- Self-ID answers are kept as tallies only: one counter per (job, block version, question, answer
-- code). No row is about a person: there is no application, candidate, time or per-answer id, so
-- no answer can be read back, joined or ordered. The S3 answer stays on the candidate side (T-969
-- keeps the candidate's own encrypted record of what was sent, which a deletion uses to take its
-- answers back out of these counters). No role holds a grant here.
CREATE TABLE "employer_self_id_tallies" (
	"job_id" uuid NOT NULL,
	"block_version" text NOT NULL,
	"question" text NOT NULL,
	"answer_code" text NOT NULL,
	"answers" integer NOT NULL,
	CONSTRAINT "employer_self_id_tallies_pk" PRIMARY KEY ("job_id", "block_version", "question", "answer_code"),
	CONSTRAINT "employer_self_id_tallies_answers_ck" CHECK ("answers" >= 0),
	CONSTRAINT "employer_self_id_tallies_block_ck" CHECK ("block_version" ~ '^[a-z]{2}-[0-9]{4}-[0-9]{1,3}$'),
	CONSTRAINT "employer_self_id_tallies_question_ck" CHECK ("question" ~ '^[a-z][a-z0-9_]{0,60}$'),
	CONSTRAINT "employer_self_id_tallies_code_ck" CHECK ("answer_code" ~ '^[a-z][a-z0-9_]{0,60}$')
);
--> statement-breakpoint
-- The published counts: only the cells left after suppression, never a total.
CREATE TABLE "employer_self_id_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"job_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"answers_counted" integer NOT NULL,
	"cells" jsonb NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employer_self_id_snapshots_counted_ck" CHECK ("answers_counted" >= 10),
	CONSTRAINT "employer_self_id_snapshots_cells_ck" CHECK (jsonb_typeof("cells") = 'array')
);
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD CONSTRAINT "employer_jobs_org_id_employer_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."employer_orgs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_jobs" ADD CONSTRAINT "employer_jobs_created_by_employer_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- The live version must be one of this job's own versions.
ALTER TABLE "employer_jobs" ADD CONSTRAINT "employer_jobs_live_version_fk" FOREIGN KEY ("live_form_version_id", "id") REFERENCES "public"."employer_form_versions"("id", "job_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_form_drafts" ADD CONSTRAINT "employer_form_drafts_job_fk" FOREIGN KEY ("job_id", "org_id") REFERENCES "public"."employer_jobs"("id", "org_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_form_drafts" ADD CONSTRAINT "employer_form_drafts_updated_by_employer_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- No cascade: a version outlives nothing it was answered on. Deleting a job that has versions fails.
ALTER TABLE "employer_form_versions" ADD CONSTRAINT "employer_form_versions_job_fk" FOREIGN KEY ("job_id", "org_id") REFERENCES "public"."employer_jobs"("id", "org_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_form_versions" ADD CONSTRAINT "employer_form_versions_created_by_employer_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employer_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_self_id_tallies" ADD CONSTRAINT "employer_self_id_tallies_job_id_employer_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."employer_jobs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "employer_self_id_snapshots" ADD CONSTRAINT "employer_self_id_snapshots_job_fk" FOREIGN KEY ("job_id", "org_id") REFERENCES "public"."employer_jobs"("id", "org_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "employer_jobs_org_idx" ON "employer_jobs" USING btree ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX "employer_jobs_created_by_idx" ON "employer_jobs" USING btree ("created_by");
--> statement-breakpoint
CREATE INDEX "employer_jobs_live_version_idx" ON "employer_jobs" USING btree ("live_form_version_id", "id");
--> statement-breakpoint
CREATE INDEX "employer_jobs_status_idx" ON "employer_jobs" USING btree ("status") WHERE "status" IN ('checking', 'listed');
--> statement-breakpoint
CREATE INDEX "employer_form_drafts_job_org_idx" ON "employer_form_drafts" USING btree ("job_id", "org_id");
--> statement-breakpoint
CREATE INDEX "employer_form_drafts_updated_by_idx" ON "employer_form_drafts" USING btree ("updated_by");
--> statement-breakpoint
CREATE INDEX "employer_form_versions_job_org_idx" ON "employer_form_versions" USING btree ("job_id", "org_id");
--> statement-breakpoint
CREATE INDEX "employer_form_versions_created_by_idx" ON "employer_form_versions" USING btree ("created_by");
--> statement-breakpoint
CREATE INDEX "employer_form_versions_org_created_idx" ON "employer_form_versions" USING btree ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX "employer_self_id_snapshots_job_org_idx" ON "employer_self_id_snapshots" USING btree ("job_id", "org_id", "taken_at");
--> statement-breakpoint
CREATE TRIGGER "employer_jobs_set_updated_at" BEFORE UPDATE ON "employer_jobs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "employer_form_drafts_set_updated_at" BEFORE UPDATE ON "employer_form_drafts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
-- D8: a version never changes. No role holds TRUNCATE on it, so no statement trigger is needed
-- (and a TRUNCATE ... CASCADE of the organisations in tests still resets it).
CREATE TRIGGER "employer_form_versions_no_update" BEFORE UPDATE OR DELETE ON "employer_form_versions" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
-- Every change to what candidates would read (the text, places and pay) bumps the revision, and a
-- listed job goes back to `checking`: the public copy keeps the last checked text until the
-- listing worker passes the new one (part 4). A held job stays held.
CREATE FUNCTION app_employer_job_revise() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW.title, NEW.description, NEW.place_ids, NEW.remote_policy, NEW.remote_countries,
      NEW.pay_min, NEW.pay_max, NEW.pay_currency, NEW.pay_period)
     IS DISTINCT FROM
     (OLD.title, OLD.description, OLD.place_ids, OLD.remote_policy, OLD.remote_countries,
      OLD.pay_min, OLD.pay_max, OLD.pay_currency, OLD.pay_period) THEN
    NEW.revision := OLD.revision + 1;
    IF OLD.status = 'listed' THEN
      NEW.status := 'checking';
      NEW.checked_at := NULL;
      NEW.checked_register_version := NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_employer_job_revise() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "employer_jobs_revise" BEFORE UPDATE ON "employer_jobs" FOR EACH ROW EXECUTE FUNCTION app_employer_job_revise();
--> statement-breakpoint
ALTER TABLE "employer_jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_jobs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_form_drafts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_form_drafts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_form_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_form_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_self_id_tallies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_self_id_tallies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_self_id_snapshots" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employer_self_id_snapshots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The employer role: the current organisation's rows; owners and recruiters write (D14).
GRANT SELECT ON "employer_jobs" TO autopilot_employer;
--> statement-breakpoint
GRANT INSERT ("org_id", "title", "description", "place_ids", "remote_policy", "remote_countries", "pay_min", "pay_max", "pay_currency", "pay_period", "closing_at", "created_by") ON "employer_jobs" TO autopilot_employer;
--> statement-breakpoint
GRANT UPDATE ("title", "description", "place_ids", "remote_policy", "remote_countries", "pay_min", "pay_max", "pay_currency", "pay_period", "closing_at") ON "employer_jobs" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_jobs_employer" ON "employer_jobs" AS PERMISSIVE FOR ALL TO autopilot_employer
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
CREATE POLICY "employer_jobs_writer_insert" ON "employer_jobs" AS RESTRICTIVE FOR INSERT TO autopilot_employer
  WITH CHECK (app_current_employer_role() IN ('owner', 'recruiter') AND created_by = app_current_employer_user());
--> statement-breakpoint
CREATE POLICY "employer_jobs_writer_update" ON "employer_jobs" AS RESTRICTIVE FOR UPDATE TO autopilot_employer
  USING (app_current_employer_role() IN ('owner', 'recruiter')) WITH CHECK (app_current_employer_role() IN ('owner', 'recruiter'));
--> statement-breakpoint
GRANT SELECT ON "employer_form_drafts" TO autopilot_employer;
--> statement-breakpoint
GRANT INSERT ("job_id", "org_id", "draft", "updated_by") ON "employer_form_drafts" TO autopilot_employer;
--> statement-breakpoint
GRANT UPDATE ("draft", "updated_by") ON "employer_form_drafts" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_form_drafts_employer" ON "employer_form_drafts" AS PERMISSIVE FOR ALL TO autopilot_employer
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
CREATE POLICY "employer_form_drafts_writer_insert" ON "employer_form_drafts" AS RESTRICTIVE FOR INSERT TO autopilot_employer
  WITH CHECK (app_current_employer_role() IN ('owner', 'recruiter') AND updated_by = app_current_employer_user());
--> statement-breakpoint
CREATE POLICY "employer_form_drafts_writer_update" ON "employer_form_drafts" AS RESTRICTIVE FOR UPDATE TO autopilot_employer
  USING (app_current_employer_role() IN ('owner', 'recruiter'))
  WITH CHECK (app_current_employer_role() IN ('owner', 'recruiter') AND updated_by = app_current_employer_user());
--> statement-breakpoint
GRANT SELECT ON "employer_form_versions" TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_form_versions_employer" ON "employer_form_versions" AS PERMISSIVE FOR SELECT TO autopilot_employer
  USING (org_id = app_current_employer_org());
--> statement-breakpoint
-- The definer functions run as the migrator, for the current organisation only, so a candidate
-- definer (employer settings pinned to '') sees none of these rows.
GRANT SELECT, UPDATE ("status", "live_form_version_id", "hold_codes", "revision", "checked_register_version", "checked_at") ON "employer_jobs" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_jobs_definer" ON "employer_jobs" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON "employer_form_versions" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_form_versions_definer" ON "employer_form_versions" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
GRANT SELECT ON "employer_self_id_tallies" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_self_id_tallies_definer" ON "employer_self_id_tallies" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (job_id IN (SELECT j.id FROM employer_jobs j WHERE j.org_id = app_current_employer_org()));
--> statement-breakpoint
GRANT SELECT, INSERT ON "employer_self_id_snapshots" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "employer_self_id_snapshots_definer" ON "employer_self_id_snapshots" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (org_id = app_current_employer_org()) WITH CHECK (org_id = app_current_employer_org());
--> statement-breakpoint
-- The listing worker (D11): reads only, column by column, only jobs in checking or listed and only
-- their live versions. It holds no grant on members, invitations, users or self-ID answers.
GRANT SELECT ("id", "org_id", "title", "description", "place_ids", "remote_policy", "remote_countries", "pay_min", "pay_max", "pay_currency", "pay_period", "pay_min_annual", "pay_max_annual", "closing_at", "status", "live_form_version_id", "job_id", "revision", "checked_register_version") ON "employer_jobs" TO autopilot_listing;
--> statement-breakpoint
CREATE POLICY "employer_jobs_listing" ON "employer_jobs" AS PERMISSIVE FOR SELECT TO autopilot_listing
  USING (status IN ('checking', 'listed'));
--> statement-breakpoint
GRANT SELECT ("id", "job_id", "org_id", "n", "schema", "self_id_block", "content_hash", "certifies") ON "employer_form_versions" TO autopilot_listing;
--> statement-breakpoint
CREATE POLICY "employer_form_versions_listing" ON "employer_form_versions" AS PERMISSIVE FOR SELECT TO autopilot_listing
  USING (EXISTS (SELECT 1 FROM employer_jobs j WHERE j.live_form_version_id = employer_form_versions.id));
--> statement-breakpoint
-- The T-005 register class of every new column (security.int.test.ts reads these).
COMMENT ON COLUMN "employer_jobs"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."org_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."title" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."description" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."place_ids" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."remote_policy" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."remote_countries" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."pay_min" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."pay_max" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."pay_currency" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."pay_period" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."pay_min_annual" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."pay_max_annual" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."closing_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."status" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."hold_codes" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."live_form_version_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."revision" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."checked_register_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."checked_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."closed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."created_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_jobs"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_drafts"."job_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_drafts"."org_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_drafts"."draft" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_drafts"."updated_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_drafts"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_drafts"."updated_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."job_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."org_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."n" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."schema" IS 'class=S1 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."self_id_block" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."content_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."certifies" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."created_by" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_form_versions"."created_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_tallies"."job_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_tallies"."block_version" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_tallies"."question" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_tallies"."answer_code" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_tallies"."answers" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_snapshots"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_snapshots"."job_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_snapshots"."org_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_snapshots"."answers_counted" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_snapshots"."cells" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "employer_self_id_snapshots"."taken_at" IS 'class=S1 flags=';
--> statement-breakpoint
-- Publish (D8, D9): a new version of the job's form, the live pointer moved to it and the job set
-- to `checking`, with one audit row, in one statement. Refuses (SQLSTATE in brackets):
-- - no live membership in the current organisation, or a viewer [42501];
-- - an organisation that is not verified [42501, `org_not_verified`];
-- - a job not in the organisation [P0002]; a closed job [55000, `job_closed`]; a job held for
--   staff review [55000, `job_held`];
-- - no pay range [23514, employer_jobs_pay_listed_ck];
-- - the 21st new version for the organisation within 24 hours [54000, `publish_cap`].
-- Publishing the form that is already live on a checking or listed job writes nothing and returns
-- that version.
CREATE FUNCTION employer_publish_job(p_job uuid, p_schema jsonb, p_content_hash text, p_self_id_block text, p_certifies boolean, p_trace text)
  RETURNS TABLE (version_id uuid, n integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = '' SET app.send_health = ''
AS $$
DECLARE
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_role text := app_current_employer_role();
  v_job employer_jobs%ROWTYPE;
  v_live employer_form_versions%ROWTYPE;
  v_recent integer;
  v_n integer;
  v_id uuid;
BEGIN
  IF v_org IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'an owner or recruiter of the organisation is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT o.verification_status FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'org_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One publish at a time per organisation, so the cap below cannot be raced past.
  PERFORM pg_advisory_xact_lock(hashtextextended('employer_publish:' || v_org::text, 0));
  SELECT * INTO v_job FROM employer_jobs j WHERE j.id = p_job AND j.org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'job not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_job.status = 'closed' THEN
    RAISE EXCEPTION 'job_closed' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- A held job waits for staff (section 5); only their decision moves it. Publishing again must
  -- not send it back to the automated checks.
  IF v_job.status = 'held' THEN
    RAISE EXCEPTION 'job_held' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_job.live_form_version_id IS NOT NULL AND v_job.status IN ('checking', 'listed') THEN
    SELECT * INTO v_live FROM employer_form_versions v WHERE v.id = v_job.live_form_version_id;
    IF v_live.content_hash = p_content_hash AND v_live.self_id_block IS NOT DISTINCT FROM p_self_id_block
       AND v_live.certifies = p_certifies THEN
      RETURN QUERY SELECT v_live.id, v_live.n;
      RETURN;
    END IF;
  END IF;
  SELECT count(*) INTO v_recent FROM employer_form_versions v
   WHERE v.org_id = v_org AND v.created_at > now() - interval '24 hours';
  IF v_recent >= 20 THEN
    RAISE EXCEPTION 'publish_cap' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  SELECT coalesce(max(v.n), 0) + 1 INTO v_n FROM employer_form_versions v WHERE v.job_id = p_job;
  INSERT INTO employer_form_versions (job_id, org_id, n, schema, self_id_block, content_hash, certifies, created_by)
    VALUES (p_job, v_org, v_n, p_schema, p_self_id_block, p_content_hash, p_certifies, v_user)
    RETURNING id INTO v_id;
  UPDATE employer_jobs j
     SET live_form_version_id = v_id, status = 'checking', hold_codes = '{}',
         revision = j.revision + 1, checked_register_version = NULL, checked_at = NULL
   WHERE j.id = p_job;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'job.publish', 'employer_job', p_job::text, p_trace);
  RETURN QUERY SELECT v_id, v_n;
END $$;
--> statement-breakpoint
-- Self-ID counts for one job (D7, review conditions on #779). Any member of the job's organisation
-- may read them; every read is audited. Returns the cells of the latest snapshot only: one row per
-- (block version, question, answer code) left visible, and no total. A new snapshot is taken here
-- when the latest is at least 7 days old (or there is none) and at least 10 answers have arrived
-- since it, counted on the question with the most answers.
CREATE FUNCTION employer_self_id_counts(p_job uuid, p_trace text)
  RETURNS TABLE (block_version text, question text, answer_code text, answers integer, as_of timestamp with time zone)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = '' SET app.send_health = ''
AS $$
DECLARE
  k constant integer := 10;
  v_org uuid := app_current_employer_org();
  v_user uuid := app_current_employer_user();
  v_last employer_self_id_snapshots%ROWTYPE;
  v_now integer;
  v_cells jsonb := '[]'::jsonb;
  q record;
  c record;
  v_codes text[];
  v_counts integer[];
  v_deltas integer[];
  v_hidden boolean[];
  v_hidden_n integer;
  v_hidden_sum integer;
  v_hidden_dsum integer;
  v_prev integer;
  v_total integer;
  v_max integer;
  v_dsum integer;
  v_dmax integer;
  i integer;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'an organisation member is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM employer_jobs j WHERE j.id = p_job AND j.org_id = v_org) THEN
    RAISE EXCEPTION 'job not found' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employer_self_id:' || p_job::text, 0));
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'self_id.read', 'employer_job', p_job::text, p_trace);
  SELECT * INTO v_last FROM employer_self_id_snapshots s
   WHERE s.job_id = p_job ORDER BY s.taken_at DESC, s.id DESC LIMIT 1;
  IF v_last.id IS NULL OR v_last.taken_at <= now() - interval '7 days' THEN
    SELECT coalesce(max(t.n), 0) INTO v_now FROM (
      SELECT sum(a.answers)::integer AS n FROM employer_self_id_tallies a WHERE a.job_id = p_job
       GROUP BY a.block_version, a.question) t;
    IF v_now - coalesce(v_last.answers_counted, 0) >= k THEN
      FOR q IN SELECT DISTINCT a.block_version AS b, a.question AS qn FROM employer_self_id_tallies a
                WHERE a.job_id = p_job ORDER BY 1, 2 LOOP
        v_codes := '{}'; v_counts := '{}'; v_deltas := '{}'; v_hidden := '{}';
        FOR c IN SELECT a.answer_code AS code, a.answers AS n FROM employer_self_id_tallies a
                  WHERE a.job_id = p_job AND a.block_version = q.b AND a.question = q.qn AND a.answers > 0
                  ORDER BY 2, 1 LOOP
          -- The value the employer last saw for this cell (0 if never shown): what it can subtract.
          SELECT (e ->> 'n')::integer INTO v_prev
            FROM employer_self_id_snapshots s, jsonb_array_elements(s.cells) AS e
           WHERE s.job_id = p_job AND e ->> 'b' = q.b AND e ->> 'q' = q.qn AND e ->> 'a' = c.code
           ORDER BY s.taken_at DESC, s.id DESC LIMIT 1;
          v_codes := v_codes || c.code; v_counts := v_counts || c.n;
          v_deltas := v_deltas || abs(c.n - coalesce(v_prev, 0));
          -- A cell is hidden below k, and when it moved by 1 to k - 1 since the employer last saw it.
          v_hidden := v_hidden || (c.n < k OR abs(c.n - coalesce(v_prev, 0)) BETWEEN 1 AND k - 1);
        END LOOP;
        SELECT coalesce(sum(n), 0), coalesce(max(n), 0), coalesce(sum(d), 0), coalesce(max(d), 0)
          INTO v_total, v_max, v_dsum, v_dmax FROM unnest(v_counts, v_deltas) AS u(n, d);
        -- Homogeneity: when fewer than k answers fall outside the largest cell, that cell would say
        -- what (nearly) everyone answered, so the whole question is hidden. The same for the
        -- answers that arrived since the employer last looked.
        CONTINUE WHEN v_total - v_max < k OR (v_dsum > 0 AND v_dsum - v_dmax < k);
        -- Complementary suppression, on the counts and on the changes: once any cell is hidden,
        -- hide the smallest visible ones until at least two are hidden, holding at least k answers
        -- together and a change of 0 or at least k together, so no hidden cell or change can be
        -- worked out from the visible ones and a known number of applications.
        SELECT count(*) FILTER (WHERE h), coalesce(sum(n) FILTER (WHERE h), 0), coalesce(sum(d) FILTER (WHERE h), 0)
          INTO v_hidden_n, v_hidden_sum, v_hidden_dsum FROM unnest(v_hidden, v_counts, v_deltas) AS u(h, n, d);
        IF v_hidden_n > 0 THEN
          FOR i IN 1 .. coalesce(array_length(v_codes, 1), 0) LOOP
            EXIT WHEN v_hidden_n >= 2 AND v_hidden_sum >= k AND (v_hidden_dsum = 0 OR v_hidden_dsum >= k);
            IF NOT v_hidden[i] THEN
              v_hidden[i] := true; v_hidden_n := v_hidden_n + 1;
              v_hidden_sum := v_hidden_sum + v_counts[i]; v_hidden_dsum := v_hidden_dsum + v_deltas[i];
            END IF;
          END LOOP;
        END IF;
        FOR i IN 1 .. coalesce(array_length(v_codes, 1), 0) LOOP
          IF NOT v_hidden[i] THEN
            v_cells := v_cells || jsonb_build_object('b', q.b, 'q', q.qn, 'a', v_codes[i], 'n', v_counts[i]);
          END IF;
        END LOOP;
      END LOOP;
      INSERT INTO employer_self_id_snapshots (job_id, org_id, answers_counted, cells)
        VALUES (p_job, v_org, v_now, v_cells)
        RETURNING * INTO v_last;
    END IF;
  END IF;
  IF v_last.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT e ->> 'b', e ->> 'q', e ->> 'a', (e ->> 'n')::integer, v_last.taken_at
      FROM jsonb_array_elements(v_last.cells) AS e
     ORDER BY 1, 2, 3;
END $$;
--> statement-breakpoint
ALTER FUNCTION employer_publish_job(uuid, jsonb, text, text, boolean, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
ALTER FUNCTION employer_self_id_counts(uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_publish_job(uuid, jsonb, text, text, boolean, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_self_id_counts(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_publish_job(uuid, jsonb, text, text, boolean, text) TO autopilot_employer;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_self_id_counts(uuid, text) TO autopilot_employer;
