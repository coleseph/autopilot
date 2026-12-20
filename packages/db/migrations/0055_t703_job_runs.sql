-- T-703 part 1: scheduler leases. One row per scheduled job (SCHEDULED_JOBS in @autopilot/contracts).
-- A worker task claims a due job with FOR UPDATE SKIP LOCKED under system scope job_scheduler, runs it,
-- then sets the next due time and the outcome, fenced on the claim's lease_id. With several tasks a job
-- runs once per period; a task that dies mid-run loses the lease at locked_until. Names, timings and
-- error code tokens only: no user data. Expand only.
CREATE TABLE "job_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"locked_by" text,
	"locked_until" timestamp with time zone,
	"lease_id" uuid,
	"last_started_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_runs_name_token" CHECK ("job_runs"."name" ~ '^[a-z_]{1,32}\.[a-z_]{1,48}$'),
	CONSTRAINT "job_runs_error_code_token" CHECK ("job_runs"."last_error_code" IS NULL OR "job_runs"."last_error_code" ~ '^[A-Za-z0-9_.:-]{1,64}$'),
	CONSTRAINT "job_runs_locked_by_token" CHECK ("job_runs"."locked_by" IS NULL OR "job_runs"."locked_by" ~ '^[A-Za-z0-9_.:-]{1,128}$')
);
--> statement-breakpoint
CREATE TRIGGER "job_runs_set_updated_at" BEFORE UPDATE ON "job_runs" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "job_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "job_runs_scheduler" ON "job_runs" FOR ALL TO autopilot_worker
  USING (app_current_system_scope() = 'job_scheduler')
  WITH CHECK (app_current_system_scope() = 'job_scheduler');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "job_runs" TO autopilot_worker;--> statement-breakpoint
COMMENT ON TABLE "job_runs" IS 'owner=system item=T-703';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."name" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."due_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."locked_by" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."locked_until" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."lease_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."last_started_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."last_ok_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."last_error_code" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."created_at" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "job_runs"."updated_at" IS 'class=S0 flags=';--> statement-breakpoint
SELECT app_breakglass_cover();
