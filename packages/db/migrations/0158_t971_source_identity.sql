-- T-971 part 1 (docs/design/T-971.md D1, D2, D3 and section 3): the identity of a job source and the
-- two tables of the crawler that finds new sources. Expand only: one nullable column, two new tables,
-- one function and one trigger. Nothing reads the tables until part 2.
--
--   * company_boards.source_key: the one key of a source, `ats:<system>:<slug>` for a board on one of
--     the six hiring systems (the slug lower-cased except Ashby's, which are case-sensitive),
--     `site:<host>` for a careers page (`jsonld`), and `feed:<name>:<slug>` for a feed reader, which
--     is not a board. app_source_key derives it and a trigger fills it on every insert and whenever
--     ats, slug or url change, the way 0106 derives the lane and the host, so no insert path can leave
--     it empty and the previous release, which does not know the column, keeps working.
--     packages/sources/src/registry/identity.ts (`boardSourceKey`) is the same mapping in TypeScript.
--   * The backfill stops when two boards share a key and names them: they are the same source under
--     two rows and an operator merges or retires one (docs/runbooks/crawl.md); code never
--     merges them. The unique index is a plain one, built after the backfill, because the migrator
--     runs inside a transaction (no CONCURRENTLY); the registry holds a few thousand rows.
--   * The column stays nullable here; SET NOT NULL is the contract step of a later release, as for
--     crawl_lane and host_key.
--   * source_candidates and source_finder_runs are global tables with no user data, so they have no
--     row level security: the worker role writes them, the app role has no grant at all.
CREATE FUNCTION app_source_key(p_ats text, p_slug text, p_url text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_ats = 'ashby' THEN 'ats:ashby:' || p_slug
    WHEN p_ats IN ('greenhouse', 'lever', 'smartrecruiters', 'workable', 'recruitee')
      THEN 'ats:' || p_ats || ':' || lower(p_slug)
    WHEN p_ats = 'jsonld'
      THEN 'site:' || regexp_replace(
             lower(coalesce(substring(p_url from '^https?://(?:[^/?#@]*@)?([^/:?#]+)'), p_slug)),
             '^www\.', '')
    ELSE 'feed:' || p_ats || ':' || p_slug
  END
$$;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "source_key" text;
--> statement-breakpoint
CREATE FUNCTION app_company_boards_source_key()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.source_key := app_source_key(NEW.ats, NEW.slug, NEW.url);
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "company_boards_source_key" BEFORE INSERT OR UPDATE OF "ats", "slug", "url", "source_key"
  ON "company_boards" FOR EACH ROW EXECUTE FUNCTION app_company_boards_source_key();
--> statement-breakpoint
UPDATE "company_boards" SET "source_key" = app_source_key("ats", "slug", "url")
 WHERE "source_key" IS DISTINCT FROM app_source_key("ats", "slug", "url");
--> statement-breakpoint
-- T-971 collision check: stop and report before the unique index would fail without saying why.
DO $$
DECLARE
  shared text;
BEGIN
  SELECT string_agg(d.source_key || ' (' || d.ids || ')', '; ' ORDER BY d.source_key) INTO shared
    FROM (SELECT source_key, string_agg(id::text, ', ' ORDER BY id) AS ids
            FROM company_boards GROUP BY source_key HAVING count(*) > 1
           ORDER BY source_key LIMIT 20) d;
  IF shared IS NOT NULL THEN
    RAISE EXCEPTION 'T-971: boards share a source key; merge or retire one of each by hand (docs/runbooks/crawl.md), then migrate again: %', shared
      USING ERRCODE = 'unique_violation';
  END IF;
END
$$;
--> statement-breakpoint
CREATE UNIQUE INDEX "company_boards_source_key_key" ON "company_boards" USING btree ("source_key");
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."source_key" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE TABLE "source_candidates" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"source_key" text NOT NULL,
	"url" text NOT NULL,
	"finder" text NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"evidence_url" text,
	"company_hint" text,
	"found_by_user" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_check_at" timestamp with time zone DEFAULT now(),
	"decided_at" timestamp with time zone,
	"board_id" uuid,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_candidates_key_shape" CHECK ("source_candidates"."source_key" ~ '^(ats|site):[^[:space:]]+$' AND length("source_candidates"."source_key") <= 300),
	CONSTRAINT "source_candidates_finder_known" CHECK ("source_candidates"."finder" IN ('common_crawl', 'homepage', 'posting_link', 'user', 'employer', 'directory')),
	CONSTRAINT "source_candidates_status_known" CHECK ("source_candidates"."status" IN ('proposed', 'accepted', 'rejected', 'duplicate')),
	CONSTRAINT "source_candidates_reason_known" CHECK ("source_candidates"."reason" IS NULL OR "source_candidates"."reason" IN ('forbidden_host', 'terms', 'robots_disallowed', 'robots_unreadable', 'not_live', 'no_jobs', 'bot_check', 'unsupported') OR "source_candidates"."reason" ~ '^same_jobs_as:[0-9a-f-]{36}$'),
	CONSTRAINT "source_candidates_accepted_has_board" CHECK (("source_candidates"."status" = 'accepted') = ("source_candidates"."board_id" IS NOT NULL)),
	CONSTRAINT "source_candidates_lengths" CHECK (length("source_candidates"."url") <= 2048 AND length("source_candidates"."evidence_url") <= 2048 AND length("source_candidates"."company_hint") <= 200),
	CONSTRAINT "source_candidates_counts" CHECK ("source_candidates"."attempts" >= 0 AND "source_candidates"."seen_count" >= 1)
);
--> statement-breakpoint
ALTER TABLE "source_candidates" ADD CONSTRAINT "source_candidates_board_id_company_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "source_candidates_source_key_key" ON "source_candidates" USING btree ("source_key");
--> statement-breakpoint
CREATE INDEX "source_candidates_next_check_idx" ON "source_candidates" USING btree ("next_check_at") WHERE "source_candidates"."status" = 'proposed';
--> statement-breakpoint
CREATE INDEX "source_candidates_board_idx" ON "source_candidates" USING btree ("board_id");
--> statement-breakpoint
CREATE TABLE "source_finder_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"finder" text NOT NULL,
	"cursor" jsonb,
	"requests" integer DEFAULT 0 NOT NULL,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"stop_reason" text,
	CONSTRAINT "source_finder_runs_finder_known" CHECK ("source_finder_runs"."finder" IN ('common_crawl', 'homepage', 'posting_link')),
	CONSTRAINT "source_finder_runs_stop_reason_known" CHECK ("source_finder_runs"."stop_reason" IS NULL OR "source_finder_runs"."stop_reason" IN ('done', 'requests', 'bytes', 'time', 'lease_lost', 'error')),
	CONSTRAINT "source_finder_runs_stop_shape" CHECK (("source_finder_runs"."stopped_at" IS NULL) = ("source_finder_runs"."stop_reason" IS NULL)),
	CONSTRAINT "source_finder_runs_counts" CHECK ("source_finder_runs"."requests" >= 0 AND "source_finder_runs"."bytes" >= 0)
);
--> statement-breakpoint
CREATE INDEX "source_finder_runs_finder_idx" ON "source_finder_runs" USING btree ("finder","started_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "source_candidates" TO autopilot_worker;
--> statement-breakpoint
-- DELETE is for the retention job only (90 days, scope retention_purge).
GRANT SELECT, INSERT, UPDATE, DELETE ON "source_finder_runs" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "source_key", "url", "finder", "found_at", "evidence_url", "company_hint", "found_by_user", "status", "reason", "attempts", "next_check_at", "decided_at", "board_id", "seen_count", "last_seen_at") ON "source_candidates" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("id", "finder", "cursor", "requests", "bytes", "started_at", "stopped_at", "stop_reason") ON "source_finder_runs" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("source_key") ON "company_boards" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "source_candidates" IS 'owner=global item=T-971';
--> statement-breakpoint
COMMENT ON TABLE "source_finder_runs" IS 'owner=global item=T-971';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."source_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."url" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."finder" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."found_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."evidence_url" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."company_hint" IS 'class=S0 flags=U';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."found_by_user" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."status" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."attempts" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."next_check_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."decided_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."seen_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_candidates"."last_seen_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."finder" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."cursor" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."requests" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."bytes" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."started_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."stopped_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "source_finder_runs"."stop_reason" IS 'class=S0 flags=';
