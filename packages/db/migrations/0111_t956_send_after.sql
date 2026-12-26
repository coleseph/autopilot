-- T-956 part 2: an Auto application over today's sending limit waits for a later day (design section
-- 6, AC 3). Expand only: one nullable column. `defer_send` sets it to the next UTC midnight, and the
-- later-day sweeper (part 4) sends rows whose time has passed after checking everything again. It is
-- a time, not personal data, so it is S1. It keeps the table's existing RLS policy and grants.
--
-- The guard pins the rule in the database: a new row starts with no `send_after`, and it changes only
-- inside a state-machine transition of that row (the `app.state_transition` setting applyTransition
-- sets, as for `state`), and never to an earlier time or back to null.
ALTER TABLE "applications" ADD COLUMN "send_after" timestamp with time zone;
--> statement-breakpoint
COMMENT ON COLUMN "applications"."send_after" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("send_after") ON "applications" TO autopilot_analytics;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_guard_application_send_after() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.send_after IS NOT NULL THEN
      RAISE EXCEPTION 'applications start with no send_after (T-956)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.send_after IS DISTINCT FROM OLD.send_after THEN
    IF coalesce(current_setting('app.state_transition', true), '') <> OLD.id::text THEN
      RAISE EXCEPTION 'applications.send_after changes only through the state machine (T-956)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.send_after IS NULL OR (OLD.send_after IS NOT NULL AND NEW.send_after < OLD.send_after) THEN
      RAISE EXCEPTION 'applications.send_after is never moved earlier (T-956)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "applications_send_after_guard" BEFORE INSERT OR UPDATE OF "send_after" ON "applications"
  FOR EACH ROW EXECUTE FUNCTION app_guard_application_send_after();
