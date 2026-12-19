-- T-706: close postings that leave a board. A job is closed only after it is absent from two complete
-- listings at least six hours apart (first_missing_at is the first absence), never from a failed or
-- partial listing, and a listing that would close more than half of a board's open jobs is held
-- (company_boards.listing_held_at) instead of applied. Expand-only: both job columns default to "never missing".
ALTER TABLE "jobs" ADD COLUMN "missing_count" smallint DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "first_missing_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "company_boards" ADD COLUMN "listing_held_at" timestamp with time zone;
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."missing_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."first_missing_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "company_boards"."listing_held_at" IS 'class=S0 flags=';

--> statement-breakpoint
GRANT SELECT ("missing_count", "first_missing_at") ON "jobs" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("listing_held_at") ON "company_boards" TO autopilot_analytics;
