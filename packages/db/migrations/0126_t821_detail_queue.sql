-- T-821: store postings from the board's list first, read details afterwards (F-46).
--
-- posting_detail_queue: one row per posting whose detail (form, pay or text) is waiting to be read,
-- or whose read ended in a final state (given_up, gone) that readers must still see
-- (docs/design/T-821.md D3). A row is deleted when its detail is read, and with its job or board.
-- It holds ids and hashes only: never posting text, no user data, so no row level security
-- (register owner: global).
--
-- posting_detail_lease_seq: every claim and every cancel draws its lease number here, so a number
-- is never issued twice, also after a row was deleted and the posting queued again.
CREATE SEQUENCE "posting_detail_lease_seq" AS bigint;
--> statement-breakpoint
CREATE TABLE "posting_detail_queue" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"board_id" uuid NOT NULL,
	"crawl_lane" text NOT NULL,
	"host_key" text NOT NULL,
	"detail_ref" jsonb NOT NULL,
	"listing_hash" text NOT NULL,
	"reason" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"priority" smallint NOT NULL,
	"queued_at" timestamp with time zone NOT NULL,
	"claim_at" timestamp with time zone NOT NULL,
	"unreadable_count" smallint DEFAULT 0 NOT NULL,
	"transit_failures" smallint DEFAULT 0 NOT NULL,
	"lease_seq" bigint NOT NULL,
	"leased_by" text,
	"lease_until" timestamp with time zone,
	CONSTRAINT "posting_detail_queue_reason_known" CHECK ("posting_detail_queue"."reason" IN ('new', 'changed', 'sweep')),
	CONSTRAINT "posting_detail_queue_state_known" CHECK ("posting_detail_queue"."state" IN ('waiting', 'given_up', 'gone')),
	CONSTRAINT "posting_detail_queue_priority_range" CHECK ("posting_detail_queue"."priority" BETWEEN 0 AND 3),
	CONSTRAINT "posting_detail_queue_ref_small" CHECK (pg_column_size("posting_detail_queue"."detail_ref") <= 1024)
);
--> statement-breakpoint
ALTER TABLE "posting_detail_queue" ADD CONSTRAINT "posting_detail_queue_job_id_jobs_id_fk"
  FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "posting_detail_queue" ADD CONSTRAINT "posting_detail_queue_board_id_company_boards_id_fk"
  FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "posting_detail_queue_claim_idx" ON "posting_detail_queue" USING btree ("crawl_lane", "host_key", "priority", "claim_at", "board_id") WHERE "posting_detail_queue"."state" = 'waiting';
--> statement-breakpoint
CREATE INDEX "posting_detail_queue_board_idx" ON "posting_detail_queue" USING btree ("board_id");
--> statement-breakpoint
CREATE INDEX "posting_detail_queue_leased_idx" ON "posting_detail_queue" USING btree ("board_id") WHERE "posting_detail_queue"."lease_until" IS NOT NULL;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "posting_detail_queue" TO autopilot_worker;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE "posting_detail_lease_seq" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ON "posting_detail_queue" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ("job_id", "board_id", "crawl_lane", "host_key", "detail_ref", "listing_hash", "reason", "state", "priority", "queued_at", "claim_at", "unreadable_count", "transit_failures", "lease_seq", "leased_by", "lease_until") ON "posting_detail_queue" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."crawl_lane" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."host_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."detail_ref" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."listing_hash" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."state" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."priority" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."queued_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."claim_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."unreadable_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."transit_failures" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."lease_seq" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."leased_by" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_detail_queue"."lease_until" IS 'class=S0 flags=';
--> statement-breakpoint
-- A job of a detail connector with no form stored has no form read: queue it as new, so readers
-- see "reading" for it. Nothing is deployed yet, so today this inserts no row.
INSERT INTO "posting_detail_queue" ("job_id", "board_id", "crawl_lane", "host_key", "detail_ref",
                                    "listing_hash", "reason", "priority", "queued_at", "claim_at", "lease_seq")
SELECT j."id", b."id", b."crawl_lane", b."host_key",
       jsonb_build_object('v', 1, 'slug', b."slug", 'id', j."external_id"),
       j."listing_hash", 'new', 1, now(), now(), nextval('posting_detail_lease_seq')
  FROM "jobs" j JOIN "company_boards" b ON b."id" = j."board_id"
 WHERE b."ats" IN ('greenhouse', 'smartrecruiters') AND j."closed_at" IS NULL
   AND j."form_schema_id" IS NULL AND j."listing_hash" IS NOT NULL AND j."external_id" IS NOT NULL
   AND b."crawl_lane" IS NOT NULL AND b."host_key" IS NOT NULL AND b."retired_at" IS NULL
ON CONFLICT ("job_id") DO NOTHING;
