-- T-865 part 1 (docs/design/T-865.md D2): the narrow table the start page counts from. Expand only: a
-- new table, one SQL function and one trigger; nothing reads the table until part 2.
--
--   * start_roles: one row for each role that has a search row (the foreign key cascades, so a closed
--     role or a duplicate has none). refreshRoleSearch writes it in the same transaction.
--   * start_role_is_hidden(role): true while one copy of the role is flagged by people or by the scam
--     check and not cleared (T-964 D2). The writers call it, and so does the trigger below.
--   * posting_report_flags trigger: moves `hidden` at once when a flag is set, cleared or removed. It is
--     a plain (invoker) function, so it runs as whoever writes the flag row: the table owner for the
--     0075 report trigger and app_posting_auto_flag, autopilot_migrator for app_posting_auto_clear and
--     support_clear_posting_flag (0088). No new definer function, so no gate to pin. Both roles need
--     what the trigger reads and writes, so autopilot_migrator gets column grants on jobs.role_id,
--     posting_report_flags (the four flag columns) and start_roles (read role_id and hidden, update hidden).
CREATE TABLE "start_roles" (
	"role_id" uuid PRIMARY KEY NOT NULL,
	"title_id" uuid,
	"level" text,
	"work_type" text,
	"refuses_sponsor" boolean NOT NULL,
	"needs_us_person" boolean NOT NULL,
	"needs_clearance" boolean NOT NULL,
	"pay_top_usd" bigint,
	"mode" text,
	"remote_us" boolean NOT NULL,
	"in_us" boolean NOT NULL,
	"place_ids" uuid[] DEFAULT '{}' NOT NULL,
	"states" text[] DEFAULT '{}' NOT NULL,
	"first_listed_at" timestamp with time zone NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	CONSTRAINT "start_roles_level_ck" CHECK ("level" IS NULL OR "level" IN ('intern', 'junior', 'mid', 'senior', 'staff', 'principal', 'distinguished', 'manager', 'senior_manager', 'director', 'senior_director', 'vp', 'c_level')),
	CONSTRAINT "start_roles_work_type_ck" CHECK ("work_type" IS NULL OR "work_type" IN ('permanent', 'contract', 'temporary', 'internship')),
	CONSTRAINT "start_roles_mode_ck" CHECK ("mode" IS NULL OR "mode" IN ('remote', 'hybrid', 'onsite'))
);--> statement-breakpoint
ALTER TABLE "start_roles" ADD CONSTRAINT "start_roles_role_id_job_search_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "job_search"("role_id") ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX "start_roles_title_idx" ON "start_roles" ("title_id") WHERE NOT "hidden";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "start_roles" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ("role_id", "title_id", "level", "work_type", "refuses_sponsor", "needs_us_person", "needs_clearance", "pay_top_usd", "mode", "remote_us", "in_us", "place_ids", "states", "first_listed_at", "hidden") ON "start_roles" TO autopilot_analytics;--> statement-breakpoint
GRANT SELECT ("role_id") ON "jobs" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("job_id", "flagged_at", "auto_flagged_at", "auto_cleared_at") ON "posting_report_flags" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("role_id", "hidden"), UPDATE ("hidden") ON "start_roles" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION start_role_is_hidden(p_role uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM "posting_report_flags" f JOIN "jobs" j ON j."id" = f."job_id"
     WHERE j."role_id" = p_role
       AND (f."flagged_at" IS NOT NULL OR (f."auto_flagged_at" IS NOT NULL AND f."auto_cleared_at" IS NULL)))
$$;--> statement-breakpoint
CREATE FUNCTION start_roles_follow_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  the_role uuid;
BEGIN
  SELECT "role_id" INTO the_role FROM "jobs" WHERE "id" = COALESCE(NEW."job_id", OLD."job_id");
  IF the_role IS NOT NULL THEN
    UPDATE "start_roles" SET "hidden" = start_role_is_hidden(the_role)
     WHERE "role_id" = the_role AND "hidden" IS DISTINCT FROM start_role_is_hidden(the_role);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "posting_report_flags_start_roles" AFTER INSERT OR UPDATE OR DELETE ON "posting_report_flags"
  FOR EACH ROW EXECUTE FUNCTION start_roles_follow_flag();--> statement-breakpoint
COMMENT ON TABLE "start_roles" IS 'owner=global item=T-865';--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."title_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."level" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."work_type" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."refuses_sponsor" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."needs_us_person" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."needs_clearance" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."pay_top_usd" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."mode" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."remote_us" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."in_us" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."place_ids" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."states" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."first_listed_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_roles"."hidden" IS 'class=S0 flags=';
