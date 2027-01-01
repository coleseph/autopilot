-- T-828 (part 1a): why a board's listing failed, and when it was last read well. Expand only.
--   company_boards.read_ok_at: a listing was read (ok or unchanged). Never set by a claim or a health probe.
--   company_boards.fail_reason: the reason of the last failed check, a code from the closed list
--     (CRAWL_FAIL_REASONS in packages/contracts); cleared by a good read. Never posting text.
--   company_boards.failing_since: when the current run of failed checks began; cleared by a good read.
-- All nullable, no backfill: a board is "never read" until its next check.
ALTER TABLE "company_boards" ADD COLUMN "read_ok_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "fail_reason" text;--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "failing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "company_boards" ADD CONSTRAINT "company_boards_fail_reason_ck" CHECK ("fail_reason" IS NULL OR "fail_reason" IN ('board_not_found', 'refused', 'rate_limited', 'http_4xx', 'http_5xx', 'http_other', 'timeout', 'dns', 'connection', 'tls', 'bad_redirect', 'address_refused', 'too_large', 'not_json', 'shape_unreadable', 'shape_changed', 'no_connector', 'unexpected'));--> statement-breakpoint
GRANT SELECT ("read_ok_at", "fail_reason", "failing_since") ON "company_boards" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."read_ok_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."fail_reason" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."failing_since" IS 'class=S0 flags=';
