-- T-411 (docs/plan/08 T-411): expand-only. No new tables; tightens the existing artifacts and
-- application_snapshots (0001/0002). application_snapshots already rejects UPDATE/DELETE/TRUNCATE
-- (0002, app_reject_mutation) and has one row per application (unique index).
-- 1. artifacts: one row per (application, kind, content hash), so recording the same rendered file twice is a no-op.
CREATE UNIQUE INDEX "artifacts_application_kind_sha_key" ON "artifacts" USING btree ("application_id","kind","content_sha256");--> statement-breakpoint
-- 2. artifacts are history: what was drafted is never edited in place (a new draft is a new row).
CREATE OR REPLACE FUNCTION app_guard_artifact_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.application_id IS DISTINCT FROM OLD.application_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.file_id IS DISTINCT FROM OLD.file_id
     OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
     OR NEW.fact_ids IS DISTINCT FROM OLD.fact_ids
     OR NEW.prompt_version IS DISTINCT FROM OLD.prompt_version
     OR NEW.validator_report IS DISTINCT FROM OLD.validator_report THEN
    RAISE EXCEPTION 'artifacts are immutable (T-411)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "artifacts_immutable" BEFORE UPDATE ON "artifacts"
  FOR EACH ROW EXECUTE FUNCTION app_guard_artifact_immutable();--> statement-breakpoint
-- 3. Every submitted application has a snapshot: at commit, a row that moved into 'submitted'
--    must have its application_snapshots row (created in the same or an earlier transaction).
CREATE OR REPLACE FUNCTION app_check_snapshot_on_submit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM application_snapshots s WHERE s.application_id = NEW.id) THEN
    RAISE EXCEPTION 'application % cannot be submitted without a snapshot (T-411)', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "applications_snapshot_on_submit" AFTER UPDATE OF "state" ON "applications"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.state = 'submitted' AND OLD.state IS DISTINCT FROM 'submitted')
  EXECUTE FUNCTION app_check_snapshot_on_submit();
