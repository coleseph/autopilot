ALTER TABLE "application_events" ALTER COLUMN "trace_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_events" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_events" ALTER COLUMN "trace_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "llm_calls" ALTER COLUMN "trace_id" SET DATA TYPE text;--> statement-breakpoint
-- T-102: trace ids are OpenTelemetry ids (text, not uuid); audit_events.user_id is NULL for
-- subjectless system events.
-- T-102 system-actor scopes. withSystemTx sets app.system_scope (transaction-local) and writes an
-- audit event for every use. Scopes that act for one user also set app.user_id, so the normal user
-- policies apply; the policies below are the only cross-user access, each tied to one scope.
CREATE OR REPLACE FUNCTION app_current_system_scope() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public, pg_temp AS $$
  SELECT nullif(current_setting('app.system_scope', true), '')
$$;
--> statement-breakpoint
-- System events without a subject user (user_id NULL); hidden from every user by the user policy.
CREATE POLICY "audit_events_system_insert" ON "audit_events" FOR INSERT TO autopilot_worker
  WITH CHECK ("user_id" IS NULL AND app_current_system_scope() IS NOT NULL);
--> statement-breakpoint
-- The outbox drainer delivers every user's messages.
CREATE POLICY "outbox_drain" ON "outbox" FOR ALL TO autopilot_worker
  USING (app_current_system_scope() = 'outbox_drain')
  WITH CHECK (app_current_system_scope() = 'outbox_drain');
--> statement-breakpoint
-- Shared job-enrichment model calls are ledgered without a user.
CREATE POLICY "llm_calls_shared_insert" ON "llm_calls" FOR INSERT TO autopilot_worker
  WITH CHECK ("user_id" IS NULL AND app_current_system_scope() = 'llm_ledger_shared');
--> statement-breakpoint
-- deletion_requests: replace the unscoped worker policy with the two deletion scopes.
DROP POLICY "deletion_requests_worker" ON "deletion_requests";
--> statement-breakpoint
CREATE POLICY "deletion_requests_scoped" ON "deletion_requests" FOR ALL TO autopilot_worker
  USING (app_current_system_scope() IN ('deletion_scheduler', 'account_deletion'))
  WITH CHECK (app_current_system_scope() IN ('deletion_scheduler', 'account_deletion'));
