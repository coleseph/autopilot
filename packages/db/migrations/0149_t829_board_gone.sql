-- T-829 (part 1): a board that answers 404 or 410 on three reads over at least three days is retired,
-- and its open jobs are closed with a reason. Expand only: new nullable or defaulted columns, no
-- column dropped or changed.
--   company_boards.gone_count / gone_first_at: reads in a row that found the board gone, and when the
--     first of them did; any clean read clears both.
--   company_boards.retired_reason: why a board was retired (gone, errors); null for older rows.
--   jobs.closed_reason: why a job was closed by something other than its listing; `board_gone` here.
ALTER TABLE "company_boards" ADD COLUMN "gone_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "gone_first_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "retired_reason" text;--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_retired_reason_ck" CHECK ("company_boards"."retired_reason" IS NULL OR "company_boards"."retired_reason" IN ('gone', 'errors'));--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "closed_reason" text;--> statement-breakpoint
GRANT SELECT ("gone_count", "gone_first_at", "retired_reason") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("closed_reason") ON "jobs" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."gone_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."gone_first_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."retired_reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "jobs"."closed_reason" IS 'class=S0 flags=';
