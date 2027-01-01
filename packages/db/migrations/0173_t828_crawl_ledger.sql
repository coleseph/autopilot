-- T-828 (part 1b): the crawl ledger, one row per run that learned something. Expand only.
--   crawl_board_runs: global, no user data, so no row level security. Written inside the refresh
--     transaction behind the lease check (a run that lost its lease leaves no row), one row per
--     (board, lease number), with an `id` of its own because the retention job deletes by `id`. Append-only: UPDATE and TRUNCATE are rejected for everyone; DELETE only
--     by the retention job (scope retention_purge) for a row older than 30 days.
--   company_boards.listed_count / elsewhere_count / listing_complete: what the last listing that was
--     read in full named, for the page and the coverage measure. Nullable: a board is "never read"
--     until its next check.
ALTER TABLE "company_boards" ADD COLUMN "listed_count" integer;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "elsewhere_count" integer;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "listing_complete" boolean;--> statement-breakpoint
CREATE TABLE "crawl_board_runs" (
	"id" uuid DEFAULT uuid_generate_v7() NOT NULL,
	"board_id" uuid NOT NULL,
	"lease_seq" bigint NOT NULL,
	"ats" text NOT NULL,
	"ended_at" timestamp with time zone DEFAULT now() NOT NULL,
	"trace_id" text,
	"outcome" text NOT NULL,
	"reason" text,
	"listed" integer DEFAULT 0 NOT NULL,
	"elsewhere" integer DEFAULT 0 NOT NULL,
	"written" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"quarantined" integer DEFAULT 0 NOT NULL,
	"details_queued" integer DEFAULT 0 NOT NULL,
	"marked_missing" integer DEFAULT 0 NOT NULL,
	"closed" integer DEFAULT 0 NOT NULL,
	"held" boolean DEFAULT false NOT NULL,
	"complete" boolean DEFAULT true NOT NULL,
	CONSTRAINT "crawl_board_runs_pkey" PRIMARY KEY ("board_id", "lease_seq"),
	CONSTRAINT "crawl_board_runs_outcome_known" CHECK ("outcome" IN ('ok', 'failed', 'paused')),
	CONSTRAINT "crawl_board_runs_reason_shape" CHECK (("outcome" = 'failed') = ("reason" IS NOT NULL)),
	CONSTRAINT "crawl_board_runs_reason_known" CHECK ("reason" IS NULL OR "reason" IN ('board_not_found', 'refused', 'rate_limited', 'http_4xx', 'http_5xx', 'http_other', 'timeout', 'dns', 'connection', 'tls', 'bad_redirect', 'address_refused', 'too_large', 'not_json', 'shape_unreadable', 'shape_changed', 'no_connector', 'unexpected')),
	CONSTRAINT "crawl_board_runs_trace_id_w3c" CHECK ("trace_id" IS NULL OR "trace_id" ~ '^[0-9a-f]{32}$')
);--> statement-breakpoint
ALTER TABLE "crawl_board_runs" ADD CONSTRAINT "crawl_board_runs_board_id_company_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "crawl_board_runs_id_key" ON "crawl_board_runs" USING btree ("id");--> statement-breakpoint
CREATE INDEX "crawl_board_runs_ended_idx" ON "crawl_board_runs" USING btree ("ended_at");--> statement-breakpoint
CREATE FUNCTION app_crawl_runs_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (
       pg_trigger_depth() > 1
       OR (app_current_system_scope() = 'retention_purge'
           AND OLD.ended_at < now() - interval '30 days')) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% on append-only table % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;--> statement-breakpoint
CREATE TRIGGER "crawl_board_runs_no_update" BEFORE UPDATE ON "crawl_board_runs" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();--> statement-breakpoint
CREATE TRIGGER "crawl_board_runs_retention" BEFORE DELETE ON "crawl_board_runs" FOR EACH ROW EXECUTE FUNCTION app_crawl_runs_guard();--> statement-breakpoint
CREATE TRIGGER "crawl_board_runs_no_truncate" BEFORE TRUNCATE ON "crawl_board_runs" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "crawl_board_runs" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ON "crawl_board_runs" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("id", "board_id", "lease_seq", "ats", "ended_at", "trace_id", "outcome", "reason", "listed", "elsewhere", "written", "unchanged", "quarantined", "details_queued", "marked_missing", "closed", "held", "complete") ON "crawl_board_runs" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("listed_count", "elsewhere_count", "listing_complete") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."board_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."lease_seq" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."ats" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."ended_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."trace_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."outcome" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."listed" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."elsewhere" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."written" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."unchanged" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."quarantined" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."details_queued" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."marked_missing" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."closed" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."held" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_runs"."complete" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."listed_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."elsewhere_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."listing_complete" IS 'class=S0 flags=';
