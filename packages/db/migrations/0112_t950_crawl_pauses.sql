-- T-950 part 2 (docs/design/T-950.md D4, D5, section 3): a pause state on boards for bot checks and
-- robots.txt refusals, a hold that keeps claims off a blocked host, and an append-only log of
-- every pause and resume. Expand-only: three new nullable or defaulted columns, two new tables.
--
-- company_boards.paused_until / paused_reason / pause_count: a paused board is not claimed before
-- paused_until. At that time it is claimed once, normally (the review): a clean answer clears the
-- pause and zeroes pause_count, another refusal doubles the pause (7 days x 2^pause_count, capped at
-- 30 days; the SQL is in packages/db/src/discovery.ts).
--
-- crawl_host_holds: one row per host while the claim must skip every board on it (a host-wide
-- refusal, or the shared budget saying the host is paused for longer than a worker waits). It only
-- steers claims: SharedHostLimiter in Valkey stays the authority for rates. Holds are overwritten,
-- never deleted by a job; an expired row is ignored.
--
-- crawl_board_events: append-only (no UPDATE, DELETE or TRUNCATE by anyone). One row per pause and
-- per resume, with the lease number and trace id of the write that caused it. Neither table holds
-- user data, so neither has row level security (register owner: global).
ALTER TABLE "company_boards" ADD COLUMN "paused_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "paused_reason" text;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "pause_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_paused_reason_known"
  CHECK ("paused_reason" IS NULL OR "paused_reason" IN ('robots_disallowed', 'bot_check', 'terms_withdrawn'));
--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_pause_shape"
  CHECK (("paused_until" IS NULL) = ("paused_reason" IS NULL));
--> statement-breakpoint
CREATE INDEX "company_boards_paused_idx" ON "company_boards" USING btree ("paused_until")
  WHERE "paused_until" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "crawl_host_holds" (
	"host_key" text PRIMARY KEY NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crawl_host_holds_reason_known"
	  CHECK ("reason" IN ('budget_paused', 'hourly_cap', 'robots_disallowed', 'bot_check'))
);
--> statement-breakpoint
CREATE TABLE "crawl_board_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"board_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text,
	"pause_count" integer NOT NULL,
	"paused_until" timestamp with time zone,
	"lease_seq" bigint,
	"trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crawl_board_events_kind_known" CHECK ("kind" IN ('paused', 'resumed')),
	CONSTRAINT "crawl_board_events_trace_id_w3c" CHECK ("trace_id" IS NULL OR "trace_id" ~ '^[0-9a-f]{32}$')
);
--> statement-breakpoint
ALTER TABLE "crawl_board_events" ADD CONSTRAINT "crawl_board_events_board_id_company_boards_id_fk"
  FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "crawl_board_events_board_idx" ON "crawl_board_events" USING btree ("board_id", "created_at");
--> statement-breakpoint
CREATE TRIGGER "crawl_board_events_no_update" BEFORE UPDATE OR DELETE ON "crawl_board_events" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "crawl_board_events_no_truncate" BEFORE TRUNCATE ON "crawl_board_events" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "crawl_host_holds" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT, INSERT ON "crawl_board_events" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ON "crawl_board_events" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ("paused_until", "paused_reason", "pause_count") ON "company_boards" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("host_key", "until", "reason", "set_by", "set_at") ON "crawl_host_holds" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("id", "board_id", "kind", "reason", "pause_count", "paused_until", "lease_seq", "trace_id", "created_at") ON "crawl_board_events" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."paused_until" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."paused_reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."pause_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_host_holds"."host_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_host_holds"."until" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_host_holds"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_host_holds"."set_by" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_host_holds"."set_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."kind" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."pause_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."paused_until" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."lease_seq" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."trace_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "crawl_board_events"."created_at" IS 'class=S0 flags=';
