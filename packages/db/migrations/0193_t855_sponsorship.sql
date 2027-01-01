-- T-855 (F-82): honest signals for people who need sponsorship. A public, dated count per employer from the US
-- Department of Labor's disclosure files (how many certified filings, for which kinds of role, in which year),
-- and the flags of a wrong company match. Nothing here is about a person, ranks a person or reaches a model,
-- and no flag names who made it. Expand only. No table here is a person's.
CREATE TABLE "sponsorship_signals" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"employer_id" text NOT NULL,
	"employer_key" text NOT NULL,
	"name" text NOT NULL,
	"fiscal_year" integer NOT NULL,
	"certified" integer NOT NULL,
	"kinds" jsonb NOT NULL,
	"file_name" text NOT NULL,
	"file_url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sponsorship_signals_count_ck" CHECK ("certified" > 0 AND "fiscal_year" BETWEEN 2000 AND 2100),
	CONSTRAINT "sponsorship_signals_kinds_ck" CHECK (jsonb_typeof("kinds") = 'array' AND jsonb_array_length("kinds") <= 3),
	CONSTRAINT "sponsorship_signals_url_ck" CHECK ("file_url" ~ '^https://[a-z0-9.-]+/')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sponsorship_signals_employer_year_key" ON "sponsorship_signals" USING btree ("employer_id","fiscal_year");
--> statement-breakpoint
CREATE INDEX "sponsorship_signals_key_idx" ON "sponsorship_signals" USING btree ("employer_key");
--> statement-breakpoint
CREATE TRIGGER "sponsorship_signals_set_updated_at" BEFORE UPDATE ON "sponsorship_signals" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT ON "sponsorship_signals" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "sponsorship_signals" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "employer_id", "employer_key", "name", "fiscal_year", "certified", "kinds", "file_name", "file_url", "created_at", "updated_at") ON "sponsorship_signals" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON TABLE "sponsorship_signals" IS 'owner=global item=T-855';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."employer_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."employer_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."name" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."fiscal_year" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."certified" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."kinds" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."file_name" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."file_url" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_signals"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
CREATE TABLE "sponsorship_flags" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"company_key" text NOT NULL,
	"employer_id" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"reports" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sponsorship_flags_state_ck" CHECK ("state" IN ('open', 'wrong', 'kept')),
	CONSTRAINT "sponsorship_flags_reports_ck" CHECK ("reports" >= 1)
);
--> statement-breakpoint
-- One row for a pair, and no person: a report says "this company is not this employer" and nothing else, so
-- one person's report hides the match for everybody until the check (AC 2). Only the worker (the check) moves
-- a flag to 'wrong' or 'kept'; a kept pair stays shown.
CREATE UNIQUE INDEX "sponsorship_flags_pair_key" ON "sponsorship_flags" USING btree ("company_key","employer_id");
--> statement-breakpoint
CREATE TRIGGER "sponsorship_flags_set_updated_at" BEFORE UPDATE ON "sponsorship_flags" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT ON "sponsorship_flags" TO autopilot_app;
--> statement-breakpoint
GRANT UPDATE ("reports") ON "sponsorship_flags" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "sponsorship_flags" TO autopilot_worker;
--> statement-breakpoint
COMMENT ON TABLE "sponsorship_flags" IS 'owner=global item=T-855';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."company_key" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."employer_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."state" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."reports" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "sponsorship_flags"."updated_at" IS 'class=S0 flags=';
