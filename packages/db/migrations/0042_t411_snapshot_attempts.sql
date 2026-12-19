-- T-411 / T-510 CO-12: after an undone observed submit the user submits again, and the snapshot
-- must record what was sent the second time. application_snapshots stays append-only: nothing is
-- updated or voided. Instead each snapshot carries an `attempt` number, and the current attempt of
-- an application is 1 + its count of `undo_observed_submit` events. The first snapshot stays as
-- history (the submit the user undid); readers and the submit guard use the current attempt.
-- The old one-row-per-application unique index is replaced by one per (application, attempt). No
-- reader depends on the old index (createSnapshot's conflict handling is target-less), and the
-- table has no production rows yet, so the swap is made here rather than in a later contract step.
ALTER TABLE "application_snapshots" ADD COLUMN "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "application_snapshots" ADD CONSTRAINT "application_snapshots_attempt_ck" CHECK ("attempt" >= 1);--> statement-breakpoint
CREATE UNIQUE INDEX "application_snapshots_application_attempt_key" ON "application_snapshots" USING btree ("application_id","attempt");--> statement-breakpoint
DROP INDEX "application_snapshots_application_key";--> statement-breakpoint
COMMENT ON COLUMN "application_snapshots"."attempt" IS 'class=S1 flags=';--> statement-breakpoint
GRANT SELECT ("attempt") ON "application_snapshots" TO autopilot_analytics;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_check_snapshot_on_submit() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM application_snapshots s
    WHERE s.application_id = NEW.id
      AND s.attempt = 1 + (
        SELECT count(*) FROM application_events e
        WHERE e.application_id = NEW.id AND e.event = 'undo_observed_submit'
      )
  ) THEN
    RAISE EXCEPTION 'application % cannot be submitted without a snapshot of this attempt (T-411)', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;
