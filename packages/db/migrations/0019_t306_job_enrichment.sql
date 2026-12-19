CREATE TABLE "geo_places" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"name" text NOT NULL,
	"ascii_name" text NOT NULL,
	"region" text,
	"country" text NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"population" integer,
	"alt_names" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_enrichments" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"content_hash" text NOT NULL,
	"enrichment_version" integer NOT NULL,
	"requirements" jsonb NOT NULL,
	"knockouts" jsonb NOT NULL,
	"model_seniority" text,
	"prompt_versions" jsonb NOT NULL,
	"cost_usd_micros" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_locations" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"job_id" uuid NOT NULL,
	"raw" text,
	"city" text,
	"region" text,
	"country" text,
	"geo_place_id" uuid,
	"lat" double precision,
	"lon" double precision,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_locations_kind_ck" CHECK ("job_locations"."kind" in ('onsite', 'hybrid', 'remote'))
);
--> statement-breakpoint
ALTER TABLE "job_knockouts" DROP CONSTRAINT "job_knockouts_kind_ck";--> statement-breakpoint
ALTER TABLE "job_knockouts" ADD COLUMN "quote_start" integer;--> statement-breakpoint
ALTER TABLE "job_knockouts" ADD COLUMN "quote_end" integer;--> statement-breakpoint
ALTER TABLE "job_knockouts" ADD COLUMN "detail" text;--> statement-breakpoint
ALTER TABLE "job_knockouts" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "job_requirements" ADD COLUMN "required" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "job_requirements" ADD COLUMN "years" integer;--> statement-breakpoint
ALTER TABLE "job_requirements" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "normalized_title" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "title_match_score" real;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "seniority_source" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "comp_period" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "comp_source" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "description_hash" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "enrich_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "enrich_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "enriched_hash" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "enriched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "enrich_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_locations" ADD CONSTRAINT "job_locations_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_locations" ADD CONSTRAINT "job_locations_geo_place_id_geo_places_id_fk" FOREIGN KEY ("geo_place_id") REFERENCES "public"."geo_places"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "geo_places_ascii_region_idx" ON "geo_places" USING btree ("ascii_name","region");--> statement-breakpoint
CREATE INDEX "geo_places_ascii_lower_idx" ON "geo_places" USING btree (lower("ascii_name"));--> statement-breakpoint
CREATE INDEX "geo_places_ascii_country_idx" ON "geo_places" USING btree ("ascii_name","country");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_places_identity_key" ON "geo_places" USING btree ("ascii_name",coalesce("region", ''),"country","lat","lon");--> statement-breakpoint
CREATE UNIQUE INDEX "job_enrichments_key" ON "job_enrichments" USING btree ("content_hash","enrichment_version");--> statement-breakpoint
CREATE INDEX "job_locations_job_idx" ON "job_locations" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "job_locations_country_region_idx" ON "job_locations" USING btree ("country","region");--> statement-breakpoint
CREATE INDEX "job_locations_geo_place_idx" ON "job_locations" USING btree ("geo_place_id");--> statement-breakpoint
CREATE INDEX "jobs_enrich_pending_idx" ON "jobs" USING btree ("enrich_status","last_seen_at") WHERE enrich_status = 'pending';--> statement-breakpoint
ALTER TABLE "job_knockouts" ADD CONSTRAINT "job_knockouts_kind_ck" CHECK ("job_knockouts"."kind" in ('citizenship', 'clearance', 'licence', 'on_site', 'no_sponsorship', 'other'));--> statement-breakpoint
ALTER TABLE "job_requirements" ADD CONSTRAINT "job_requirements_kind_ck" CHECK ("job_requirements"."kind" in ('skill', 'experience', 'education', 'certification', 'language', 'authorization', 'other'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_enrich_status_ck" CHECK ("jobs"."enrich_status" in ('pending', 'done', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_seniority_source_ck" CHECK ("jobs"."seniority_source" in ('title', 'model', 'none'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_comp_period_ck" CHECK ("jobs"."comp_period" in ('year', 'month', 'hour'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_comp_source_ck" CHECK ("jobs"."comp_source" in ('ats', 'text'));--> statement-breakpoint

-- T-306: grants, triggers and classification comments (global tables: app reads, worker writes).

CREATE TRIGGER "geo_places_set_updated_at" BEFORE UPDATE ON "geo_places" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
GRANT SELECT ON "geo_places" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "geo_places" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "name", "ascii_name", "region", "country", "lat", "lon", "population", "alt_names", "created_at", "updated_at") ON "geo_places" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "geo_places" IS 'owner=global item=T-306';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."ascii_name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."region" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."country" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."lat" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."lon" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."population" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."alt_names" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "geo_places"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
CREATE TRIGGER "job_enrichments_set_updated_at" BEFORE UPDATE ON "job_enrichments" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
GRANT SELECT ON "job_enrichments" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_enrichments" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "content_hash", "enrichment_version", "requirements", "knockouts", "model_seniority", "prompt_versions", "cost_usd_micros", "created_at", "updated_at") ON "job_enrichments" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "job_enrichments" IS 'owner=global item=T-306';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."content_hash" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."enrichment_version" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."requirements" IS 'class=S0 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."knockouts" IS 'class=S0 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."model_seniority" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."prompt_versions" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."cost_usd_micros" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_enrichments"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
CREATE TRIGGER "job_locations_set_updated_at" BEFORE UPDATE ON "job_locations" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
GRANT SELECT ON "job_locations" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "job_locations" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("id", "job_id", "raw", "city", "region", "country", "geo_place_id", "lat", "lon", "kind", "created_at", "updated_at") ON "job_locations" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON TABLE "job_locations" IS 'owner=global item=T-306';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."job_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."raw" IS 'class=S0 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."city" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."region" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."country" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."geo_place_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."lat" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."lon" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."kind" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_locations"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("normalized_title", "title_match_score", "seniority_source", "comp_period", "comp_source", "description_hash", "enrich_status", "enrich_attempts", "enriched_hash", "enriched_at", "enrich_claimed_at") ON "jobs" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "jobs"."normalized_title" IS 'class=S0 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."title_match_score" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."seniority_source" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."comp_period" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."comp_source" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."description_hash" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enrich_status" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enrich_attempts" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enriched_hash" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enriched_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."enrich_claimed_at" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("required", "years", "content_hash") ON "job_requirements" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."required" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."years" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_requirements"."content_hash" IS 'class=S0 flags=';--> statement-breakpoint
GRANT SELECT ("quote_start", "quote_end", "detail", "content_hash") ON "job_knockouts" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."quote_start" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."quote_end" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."detail" IS 'class=S0 flags=U';--> statement-breakpoint
COMMENT ON COLUMN "job_knockouts"."content_hash" IS 'class=S0 flags=';
