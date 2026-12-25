-- T-820: expand-only. An agent's outbound draft is kept exactly as it was written, so the text a
-- user approves (T-930 AC 1) is the text that is sent. 0002 grants UPDATE on outbound_drafts to the
-- app and worker roles with only the updated_at trigger; no code updates a draft (it is inserted
-- with its action, packages/db/src/agents.ts), so this holds from creation, before and after the
-- action is approved, and for every role. Only updated_at may change. DELETE (retention purge,
-- account deletion cascade) is unaffected.
CREATE OR REPLACE FUNCTION app_guard_outbound_draft_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.action_id IS DISTINCT FROM OLD.action_id
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.recipient_name IS DISTINCT FROM OLD.recipient_name
     OR NEW.recipient_email IS DISTINCT FROM OLD.recipient_email
     OR NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.fact_ids IS DISTINCT FROM OLD.fact_ids
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'outbound drafts are immutable (T-820)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "outbound_drafts_immutable" BEFORE UPDATE ON "outbound_drafts"
  FOR EACH ROW EXECUTE FUNCTION app_guard_outbound_draft_immutable();
