-- T-822: one bad posting never blocks a board (F-47), and pay wider than 32 bits (F-48).
--
-- posting_quarantine: one row per posting that a board's list names but that could not be read,
-- with a reason code and a field path of our own schemas. It never holds posting text (the path is
-- checked against a fixed character set). A row is removed when the posting reads again, when a
-- complete listing no longer names it, or with its board. No user data, so no row level security
-- (register owner: global).
--
-- jobs.pay_min / pay_max: the pay range as bigint, so a yearly salary in rupiah or dong fits. This
-- is the expand step: the 32-bit comp_min / comp_max stay and are still written when the figure
-- fits, so the release before this one keeps working. Readers take coalesce(pay, comp). The
-- contract step (dropping comp_min / comp_max) waits until this release is live everywhere.
ALTER TABLE "jobs" ADD COLUMN "pay_min" bigint;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "pay_max" bigint;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_pay_range_ck"
  CHECK (("jobs"."pay_min" is null or "jobs"."pay_min" between 0 and 9007199254740991) and ("jobs"."pay_max" is null or "jobs"."pay_max" between 0 and 9007199254740991));
--> statement-breakpoint
UPDATE "jobs" SET "pay_min" = "comp_min", "pay_max" = "comp_max"
  WHERE ("comp_min" IS NOT NULL OR "comp_max" IS NOT NULL)
    AND coalesce("comp_min", 0) >= 0 AND coalesce("comp_max", 0) >= 0;
--> statement-breakpoint
CREATE TABLE "posting_quarantine" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"board_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"reason" text NOT NULL,
	"field_path" text DEFAULT '' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posting_quarantine_reason_known"
	  CHECK ("posting_quarantine"."reason" IN ('entry_unreadable', 'normalize_failed', 'record_invalid', 'no_link')),
	CONSTRAINT "posting_quarantine_external_id_len"
	  CHECK (char_length("posting_quarantine"."external_id") BETWEEN 1 AND 200),
	CONSTRAINT "posting_quarantine_field_path_safe"
	  CHECK ("posting_quarantine"."field_path" ~ '^[A-Za-z0-9_.-]{0,200}$')
);
--> statement-breakpoint
ALTER TABLE "posting_quarantine" ADD CONSTRAINT "posting_quarantine_board_id_company_boards_id_fk"
  FOREIGN KEY ("board_id") REFERENCES "public"."company_boards"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "posting_quarantine" ADD CONSTRAINT "posting_quarantine_source_id_job_sources_id_fk"
  FOREIGN KEY ("source_id") REFERENCES "public"."job_sources"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "posting_quarantine_posting_key" ON "posting_quarantine" USING btree ("board_id", "source_id", "external_id");
--> statement-breakpoint
CREATE INDEX "posting_quarantine_source_idx" ON "posting_quarantine" USING btree ("source_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "posting_quarantine" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ON "posting_quarantine" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT ("pay_min", "pay_max") ON "jobs" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("id", "board_id", "source_id", "external_id", "reason", "field_path", "first_seen_at", "last_seen_at") ON "posting_quarantine" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."pay_min" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."pay_max" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."board_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."source_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."external_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."field_path" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."first_seen_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "posting_quarantine"."last_seen_at" IS 'class=S0 flags=';
