-- T-107: applications.state changes only through the state machine (doc 04 section 4, TM-DB-02).
--
-- applyTransition() (src/applications.ts) sets app.state_transition to the application id,
-- transaction-locally, for the single UPDATE it makes, and writes the matching
-- application_events row in the same transaction. Two triggers enforce that:
--   1. applications_state_guard (BEFORE): a state change is rejected unless app.state_transition
--      names this row; new rows may start only in an initial state.
--   2. applications_state_event (DEFERRED constraint trigger): at commit, every state change has
--      an application_events row for the same edge written in this transaction (created_at = now(),
--      the transaction start time, so it also holds when the event is inserted inside a savepoint).
CREATE OR REPLACE FUNCTION app_guard_application_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state NOT IN ('discovered', 'matched', 'queued') THEN
      RAISE EXCEPTION 'applications must start in discovered, matched or queued (T-107)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.state_changed_at := now();
    RETURN NEW;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF coalesce(current_setting('app.state_transition', true), '') <> OLD.id::text THEN
      RAISE EXCEPTION 'applications.state changes only through the state machine (T-107)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.state_changed_at := now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "applications_state_guard" BEFORE INSERT OR UPDATE ON "applications"
  FOR EACH ROW EXECUTE FUNCTION app_guard_application_state();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_check_application_state_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT EXISTS (
    SELECT 1 FROM application_events e
    WHERE e.application_id = NEW.id
      AND e.from_state = OLD.state
      AND e.to_state = NEW.state
      AND e.created_at = now()
  ) THEN
    RAISE EXCEPTION 'state change % -> % has no application_events row (T-107)', OLD.state, NEW.state
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "applications_state_event" AFTER UPDATE OF "state" ON "applications"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_check_application_state_event();
--> statement-breakpoint
-- Outbox delivery status (T-107): pending -> delivered, or dead after the retry budget.
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_status_ck" CHECK ("status" IN ('pending', 'delivered', 'dead'));
