-- T-961 part 1 (docs/design/T-961.md D1 to D3, section 3, migration A): a stable id for each role,
-- the authority tier of each posting, and the history of merges, splits and primary changes.
-- Expand-only: two new nullable columns on jobs, two new tables, nothing is read yet. The backfill
-- is a worker task (job_roles.backfill), not part of this migration, so no lock is held on `jobs`.
--
--   * job_roles: one row per copy group. `merged_into` points at a live role (never a chain),
--     `split_from` at the role a copy left. A merged role is closed.
--   * jobs.role_id: the role of the posting; every copy carries its root's role id (invariant test).
--   * jobs.source_tier: where the posting came from (D3). Written by the workers only.
--   * job_role_events: append-only history, kept as long as the role.
-- Neither table holds user data, so neither has a user RLS policy; both are global, the worker
-- writes, and the app reads job_roles only.
CREATE TABLE "job_roles" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"open" boolean DEFAULT true NOT NULL,
	"primary_job_id" uuid,
	"merged_into" uuid,
	"split_from" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_roles_merged_into_ck" CHECK ("merged_into" IS NULL OR "merged_into" <> "id"),
	CONSTRAINT "job_roles_merged_closed_ck" CHECK ("merged_into" IS NULL OR NOT "open")
);
--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_primary_job_id_jobs_id_fk" FOREIGN KEY ("primary_job_id") REFERENCES "jobs"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_merged_into_job_roles_id_fk" FOREIGN KEY ("merged_into") REFERENCES "job_roles"("id");
--> statement-breakpoint
ALTER TABLE "job_roles" ADD CONSTRAINT "job_roles_split_from_job_roles_id_fk" FOREIGN KEY ("split_from") REFERENCES "job_roles"("id");
--> statement-breakpoint
CREATE INDEX "job_roles_merged_into_idx" ON "job_roles" ("merged_into");
--> statement-breakpoint
CREATE INDEX "job_roles_primary_job_idx" ON "job_roles" ("primary_job_id");
--> statement-breakpoint
CREATE INDEX "job_roles_split_from_idx" ON "job_roles" ("split_from");
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "role_id" uuid;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "source_tier" text;
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_role_id_job_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "job_roles"("id");
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_source_tier_ck" CHECK ("source_tier" IS NULL OR "source_tier" IN ('employer_posted', 'employer_claimed', 'company_site', 'job_board'));
--> statement-breakpoint
CREATE INDEX "jobs_role_id_idx" ON "jobs" ("role_id");
--> statement-breakpoint
CREATE TABLE "job_role_events" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"role_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"other_role_id" uuid,
	"other_job_id" uuid,
	"reason" text NOT NULL,
	"trace_id" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "job_role_events_kind_ck" CHECK ("kind" IN ('created', 'merged', 'split', 'primary_changed', 'closed', 'reopened'))
);
--> statement-breakpoint
ALTER TABLE "job_role_events" ADD CONSTRAINT "job_role_events_role_id_job_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "job_roles"("id");
--> statement-breakpoint
CREATE INDEX "job_role_events_role_idx" ON "job_role_events" ("role_id", "occurred_at");
--> statement-breakpoint
CREATE TRIGGER "job_role_events_append_only" BEFORE UPDATE OR DELETE ON "job_role_events" FOR EACH ROW EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER "job_role_events_no_truncate" BEFORE TRUNCATE ON "job_role_events" FOR EACH STATEMENT EXECUTE FUNCTION app_reject_mutation();
--> statement-breakpoint
GRANT SELECT ON "job_roles" TO autopilot_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "job_roles" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT, INSERT ON "job_role_events" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("id", "open", "primary_job_id", "merged_into", "split_from", "created_at", "updated_at") ON "job_roles" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("id", "role_id", "kind", "other_role_id", "other_job_id", "reason", "trace_id", "occurred_at") ON "job_role_events" TO autopilot_analytics;
--> statement-breakpoint
GRANT SELECT ("role_id", "source_tier") ON "jobs" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "jobs"."source_tier" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."open" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."primary_job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."merged_into" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."split_from" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_roles"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."kind" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."other_role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."other_job_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."reason" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."trace_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "job_role_events"."occurred_at" IS 'class=S0 flags=';
