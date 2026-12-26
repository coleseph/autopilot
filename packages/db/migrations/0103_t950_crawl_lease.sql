-- T-950 part 1 (docs/design/T-950.md D1, D3, D4, section 3): a numbered lease per claimed board, and
-- the lane and host each board is crawled from. Expand-only: every column is new, nullable or has a
-- default that means "as before" (lease_seq 0, no holder), so the running tick keeps working while
-- this migrates. The two new tables of the design (crawl_host_holds, crawl_board_events) and the
-- pause columns belong to part 2 and are not created here.
--
-- Why SQL functions: `crawl_lane` and `host_key` are derived from the board's connector and slug.
-- The backfill below and the BEFORE INSERT trigger use the two functions, so no insert of any kind
-- (the registry upsert, the directory import, a test seed) can leave them empty, and no SQL calls
-- TypeScript. packages/sources/src/core/lanes.ts holds the same mapping for the workers, and
-- apps/workers/src/discovery/lanes.int.test.ts proves the two agree for every registered connector.
-- A connector added later (T-971 to T-973) needs a migration that replaces these functions, and that
-- test fails until it exists.
ALTER TABLE "company_boards" ADD COLUMN "crawl_lane" text;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "host_key" text;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "lease_seq" bigint DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "leased_by" text;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "lease_until" timestamp with time zone;
--> statement-breakpoint
CREATE FUNCTION app_crawl_lane(p_ats text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_ats IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable') THEN 'ats_feed'
    WHEN p_ats IN ('hn_whos_hiring', 'the_muse', 'arbeitnow', 'adzuna', 'usajobs') THEN 'job_board'
    ELSE 'company_site'
  END
$$;
--> statement-breakpoint
CREATE FUNCTION app_crawl_host_key(p_ats text, p_slug text, p_url text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_ats
    WHEN 'greenhouse' THEN 'boards-api.greenhouse.io'
    WHEN 'lever' THEN 'api.lever.co'
    WHEN 'ashby' THEN 'api.ashbyhq.com'
    WHEN 'smartrecruiters' THEN 'api.smartrecruiters.com'
    WHEN 'workable' THEN 'apply.workable.com'
    WHEN 'recruitee' THEN lower(p_slug) || '.recruitee.com'
    WHEN 'hn_whos_hiring' THEN 'hn.algolia.com'
    WHEN 'the_muse' THEN 'www.themuse.com'
    WHEN 'arbeitnow' THEN 'www.arbeitnow.com'
    WHEN 'adzuna' THEN 'api.adzuna.com'
    WHEN 'usajobs' THEN 'data.usajobs.gov'
    ELSE coalesce(lower(substring(p_url from '^https?://([^/:?#@]+)')), 'unknown')
  END
$$;
--> statement-breakpoint
CREATE FUNCTION app_company_boards_crawl_keys()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.crawl_lane IS NULL THEN NEW.crawl_lane := app_crawl_lane(NEW.ats); END IF;
  IF NEW.host_key IS NULL THEN NEW.host_key := app_crawl_host_key(NEW.ats, NEW.slug, NEW.url); END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "company_boards_crawl_keys" BEFORE INSERT ON "company_boards"
  FOR EACH ROW EXECUTE FUNCTION app_company_boards_crawl_keys();
--> statement-breakpoint
-- The registry holds a few thousand boards, so one statement is enough.
UPDATE "company_boards"
   SET "crawl_lane" = app_crawl_lane("ats"),
       "host_key" = app_crawl_host_key("ats", "slug", "url")
 WHERE "crawl_lane" IS NULL OR "host_key" IS NULL;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_crawl_lane_known"
  CHECK ("crawl_lane" IN ('ats_feed', 'company_site', 'job_board', 'source_finding')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "company_boards" VALIDATE CONSTRAINT "company_boards_crawl_lane_known";
--> statement-breakpoint
-- crawl_lane and host_key stay nullable here (expand): the previous release inserts boards without
-- them, which the BEFORE INSERT trigger fills. SET NOT NULL is the contract step of a later release.
CREATE INDEX "company_boards_lane_due_idx" ON "company_boards" USING btree
  ("crawl_lane", (coalesce("due_at", "last_checked_at")), "id") WHERE "retired_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "company_boards_host_key_idx" ON "company_boards" USING btree ("host_key");
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."crawl_lane" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."host_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."lease_seq" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."leased_by" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."lease_until" IS 'class=S0 flags=';
--> statement-breakpoint
GRANT SELECT ("crawl_lane", "host_key", "lease_seq", "leased_by", "lease_until") ON "company_boards" TO autopilot_analytics;
