-- T-607 (ADR-0015, TM-AGT-01, TM-INB-04): no agent action executes without approval, whatever the
-- code path. New actions start pending_approval with no approval fields, belong to a running run of
-- the same user (runs start only from a user session, so email-derived content cannot create one
-- on its own), keep their identity fields, and move only along the lifecycle in
-- packages/agents/src/transitions.ts. Only the API role (autopilot_app) may approve.
-- Expand-only: adds checks and a trigger.
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_status_ck"
  CHECK ("status" in ('running', 'completed', 'killed', 'budget_exhausted', 'failed'));
--> statement-breakpoint
ALTER TABLE "agent_actions" ADD CONSTRAINT "agent_actions_approval_ck"
  CHECK (("status" not in ('approved', 'executed') OR ("approved_at" IS NOT NULL AND "approved_session_id" IS NOT NULL))
     AND ("status" = 'executed') = ("executed_at" IS NOT NULL));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_guard_agent_action() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- Another user's row is a permission error, as RLS would report it (BEFORE triggers run first).
  IF app_current_user_id() IS NOT NULL AND NEW."user_id" IS DISTINCT FROM app_current_user_id() THEN
    RAISE EXCEPTION 'agent_actions: row belongs to another user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'pending_approval' OR NEW."approved_at" IS NOT NULL
       OR NEW."approved_session_id" IS NOT NULL OR NEW."executed_at" IS NOT NULL THEN
      RAISE EXCEPTION 'agent_actions: a new action must be pending_approval' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."run_id" IS NULL OR NOT EXISTS (
      SELECT 1 FROM "agent_runs" r
      WHERE r."id" = NEW."run_id" AND r."user_id" = NEW."user_id" AND r."status" = 'running'
    ) THEN
      RAISE EXCEPTION 'agent_actions: an action needs a running run of the same user' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."user_id" IS DISTINCT FROM OLD."user_id" OR NEW."run_id" IS DISTINCT FROM OLD."run_id"
     OR NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."target" IS DISTINCT FROM OLD."target"
     OR NEW."draft_id" IS DISTINCT FROM OLD."draft_id" THEN
    RAISE EXCEPTION 'agent_actions: identity fields are immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."status" = OLD."status" THEN
    IF NEW."approved_at" IS DISTINCT FROM OLD."approved_at"
       OR NEW."approved_session_id" IS DISTINCT FROM OLD."approved_session_id"
       OR NEW."executed_at" IS DISTINCT FROM OLD."executed_at" THEN
      RAISE EXCEPTION 'agent_actions: approval fields change only with the status' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'pending_approval' AND NEW."status" = 'approved' THEN
    -- Only the API request role approves: worker code (the runner, a workflow step) never can.
    IF current_user <> 'autopilot_app' THEN
      RAISE EXCEPTION 'agent_actions: only the user, through the API, can approve an action' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  ELSIF OLD."status" = 'pending_approval' AND NEW."status" IN ('rejected', 'expired')
        AND NEW."approved_at" IS NULL AND NEW."approved_session_id" IS NULL THEN
    RETURN NEW;
  ELSIF OLD."status" = 'approved' AND NEW."status" IN ('executed', 'expired')
        AND NEW."approved_at" = OLD."approved_at"
        AND NEW."approved_session_id" = OLD."approved_session_id" THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'agent_actions: % -> % is not allowed', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
END
$$;
--> statement-breakpoint
CREATE TRIGGER "agent_actions_guard" BEFORE INSERT OR UPDATE ON "agent_actions"
  FOR EACH ROW EXECUTE FUNCTION app_guard_agent_action();
