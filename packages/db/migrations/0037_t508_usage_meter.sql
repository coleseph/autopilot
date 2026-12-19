-- T-508 part 3b: Stripe meter reporting for usage_ledger (docs/design/T-508.md section 8).
-- Expand only: three new columns with defaults, a partial index, a gate policy and one SECURITY
-- DEFINER function that lists, by user id only, accounts with usage still to report.
-- meter_state: pending (to send), sent (Stripe accepted it), local (never sent: another meter, or no
-- Stripe customer, so free-plan usage stays local), expired (older than 30 days unsent; alerted),
-- voided (the act was undone before the row was sent, e.g. undo_observed_submit; never sent).
ALTER TABLE "usage_ledger" ADD COLUMN "meter_state" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "meter_sent_at" timestamp with time zone;
--> statement-breakpoint
-- The act a row counts (an application id for applications_submitted): one row per act, so an
-- undone and re-submitted application is metered once.
ALTER TABLE "usage_ledger" ADD COLUMN "source_id" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX "usage_ledger_source_key" ON "usage_ledger" USING btree ("meter", "source_id");
--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_meter_state_ck"
  CHECK ("meter_state" IN ('pending', 'sent', 'local', 'expired', 'voided'));
--> statement-breakpoint
CREATE INDEX "usage_ledger_meter_pending_idx" ON "usage_ledger" USING btree ("user_id", "created_at")
  WHERE "meter_state" = 'pending';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."meter_state" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."meter_sent_at" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "usage_ledger"."source_id" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT SELECT ("meter_state", "meter_sent_at", "source_id") ON "usage_ledger" TO autopilot_analytics;
--> statement-breakpoint
-- The definer function reads through this gate only; it returns user ids, never usage.
CREATE POLICY "usage_ledger_gate" ON "usage_ledger" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.billing_lookup', true) = 'on');
--> statement-breakpoint
GRANT SELECT ("user_id", "meter_state") ON "usage_ledger" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_billing_meter_users(p_limit integer)
  RETURNS TABLE (user_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'limit between 1 and 10000' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.billing_lookup', 'on', true);
  RETURN QUERY
    SELECT DISTINCT u."user_id" FROM "usage_ledger" u
     WHERE u."meter_state" = 'pending'
     ORDER BY u."user_id"
     LIMIT p_limit;
  PERFORM set_config('app.billing_lookup', '', true);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_billing_meter_users(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_billing_meter_users(integer) TO autopilot_worker;
--> statement-breakpoint
SELECT app_breakglass_cover();
