-- T-961 fix (Security's find): a posting flagged as a scam, by people or by the automatic check and not
-- cleared, must not be shown by search, counts or alerts. Expand only: one SQL function and one trigger.
--
--   * job_is_auto_flagged(job): the automatic flag stands (`auto_flagged_at` set, `auto_cleared_at` empty),
--     as notAutoFlagged in posting-auto-flag.ts. The people's report count (`flagged_at`) only queues a
--     posting for review and never takes it out of search (Security).
--   * posting_report_flags triggers: only when the automatic flag is set, renewed, cleared or removed.
--     The role's search row goes at once if its main copy is flagged or no open copy is left unflagged
--     (the start count follows through the cascade), and any other row is marked as due for a refresh.
--     The scam pass then rebuilds the row in the same transaction (refreshRolesOfJobs), and after a
--     clear the ten-minute reconcile does. The rebuild chooses an unflagged main copy and reads nothing
--     from a flagged one. A plain (invoker) function, as start_roles_follow_flag (0144):
--     it runs as the table owner or autopilot_migrator, so both need what it touches.
GRANT SELECT ("id", "closed_at") ON "jobs" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("role_id", "primary_job_id"), DELETE, UPDATE ("refreshed_at") ON "job_search" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION job_is_auto_flagged(p_job uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM "posting_report_flags" f
     WHERE f."job_id" = p_job AND f."auto_flagged_at" IS NOT NULL AND f."auto_cleared_at" IS NULL)
$$;--> statement-breakpoint
CREATE FUNCTION search_follow_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  the_role uuid;
BEGIN
  SELECT "role_id" INTO the_role FROM "jobs" WHERE "id" = COALESCE(NEW."job_id", OLD."job_id");
  IF the_role IS NULL THEN
    RETURN NULL;
  END IF;
  DELETE FROM "job_search" s
   WHERE s."role_id" = the_role
     AND (job_is_auto_flagged(s."primary_job_id")
          OR NOT EXISTS (SELECT 1 FROM "jobs" j
                          WHERE j."role_id" = the_role AND j."closed_at" IS NULL AND NOT job_is_auto_flagged(j."id")));
  UPDATE "job_search" SET "refreshed_at" = 'epoch' WHERE "role_id" = the_role;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "posting_report_flags_job_search" AFTER INSERT OR UPDATE ON "posting_report_flags"
  FOR EACH ROW WHEN (NEW."auto_flagged_at" IS NOT NULL) EXECUTE FUNCTION search_follow_flag();--> statement-breakpoint
CREATE TRIGGER "posting_report_flags_job_search_del" AFTER DELETE ON "posting_report_flags"
  FOR EACH ROW WHEN (OLD."auto_flagged_at" IS NOT NULL) EXECUTE FUNCTION search_follow_flag();
