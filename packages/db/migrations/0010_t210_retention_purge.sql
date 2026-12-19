-- T-210: retention purge scope. Expand-only: new policies, one grant, one function body.
-- The retention job (apps/workers/src/retention) runs under system scope `retention_purge` as
-- autopilot_worker. That scope sees and deletes only rows that are already due under the register
-- rule; it has no INSERT or UPDATE path and no user subject. Generated from RETENTION_RULES by
-- tools/privacy/gen-retention-migration.ts; apps/workers/src/retention/migration.test.ts fails on drift.
-- Tables without RLS (job_raw, stripe_webhook_events) are covered by the worker's table grants.
--
-- audit_events is append-only. The trigger now also lets a DELETE through when the transaction
-- runs under `retention_purge`; every other table and every other scope still rejects it.
GRANT DELETE ON "audit_events" TO autopilot_worker;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_reject_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND TG_TABLE_NAME = 'audit_events'
     AND app_current_system_scope() = 'retention_purge' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% on append-only table % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;--> statement-breakpoint
-- BEGIN GENERATED
CREATE POLICY "extension_pairings_retention_select" ON "extension_pairings" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (LEAST("extension_pairings"."revoked_at", "extension_pairings"."expires_at") < now() - interval '90 days'));
--> statement-breakpoint
CREATE POLICY "extension_pairings_retention_delete" ON "extension_pairings" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (LEAST("extension_pairings"."revoked_at", "extension_pairings"."expires_at") < now() - interval '90 days'));
--> statement-breakpoint
CREATE POLICY "matches_retention_select" ON "matches" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "jobs" p WHERE p."id" = "matches"."job_id" AND p."closed_at" < now() - interval '1 years')));
--> statement-breakpoint
CREATE POLICY "matches_retention_delete" ON "matches" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "jobs" p WHERE p."id" = "matches"."job_id" AND p."closed_at" < now() - interval '1 years')));
--> statement-breakpoint
CREATE POLICY "needs_you_items_retention_select" ON "needs_you_items" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("needs_you_items"."resolved_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "needs_you_items_retention_delete" ON "needs_you_items" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("needs_you_items"."resolved_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "email_events_retention_select" ON "email_events" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("email_events"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
CREATE POLICY "email_events_retention_delete" ON "email_events" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("email_events"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
CREATE POLICY "undo_log_retention_select" ON "undo_log" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("undo_log"."created_at" < now() - interval '30 days'));
--> statement-breakpoint
CREATE POLICY "undo_log_retention_delete" ON "undo_log" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("undo_log"."created_at" < now() - interval '30 days'));
--> statement-breakpoint
CREATE POLICY "recommendations_retention_select" ON "recommendations" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("recommendations"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "recommendations_retention_delete" ON "recommendations" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("recommendations"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "agent_runs_retention_select" ON "agent_runs" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("agent_runs"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "agent_runs_retention_delete" ON "agent_runs" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("agent_runs"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "agent_actions_retention_select" ON "agent_actions" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("agent_actions"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "agent_actions_retention_delete" ON "agent_actions" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("agent_actions"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "outbound_drafts_retention_select" ON "outbound_drafts" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("outbound_drafts"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "outbound_drafts_retention_delete" ON "outbound_drafts" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("outbound_drafts"."created_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "contacts_retention_select" ON "contacts" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("contacts"."updated_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "contacts_retention_delete" ON "contacts" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("contacts"."updated_at" < now() - interval '1 years'));
--> statement-breakpoint
CREATE POLICY "deletion_requests_retention_select" ON "deletion_requests" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("deletion_requests"."completed_at" < now() - interval '3 years' AND "deletion_requests"."status" IN ('completed')));
--> statement-breakpoint
CREATE POLICY "deletion_requests_retention_delete" ON "deletion_requests" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("deletion_requests"."completed_at" < now() - interval '3 years' AND "deletion_requests"."status" IN ('completed')));
--> statement-breakpoint
CREATE POLICY "audit_events_retention_select" ON "audit_events" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("audit_events"."created_at" < now() - interval '3 years'));
--> statement-breakpoint
CREATE POLICY "audit_events_retention_delete" ON "audit_events" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("audit_events"."created_at" < now() - interval '3 years'));
--> statement-breakpoint
CREATE POLICY "llm_calls_retention_select" ON "llm_calls" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("llm_calls"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
CREATE POLICY "llm_calls_retention_delete" ON "llm_calls" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("llm_calls"."created_at" < now() - interval '18 months'));
--> statement-breakpoint
CREATE POLICY "usage_ledger_retention_select" ON "usage_ledger" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("usage_ledger"."created_at" < now() - interval '7 years'));
--> statement-breakpoint
CREATE POLICY "usage_ledger_retention_delete" ON "usage_ledger" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("usage_ledger"."created_at" < now() - interval '7 years'));
--> statement-breakpoint
CREATE POLICY "subscriptions_retention_select" ON "subscriptions" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("subscriptions"."created_at" < now() - interval '7 years'));
--> statement-breakpoint
CREATE POLICY "subscriptions_retention_delete" ON "subscriptions" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("subscriptions"."created_at" < now() - interval '7 years'));
--> statement-breakpoint
CREATE POLICY "outbox_retention_select" ON "outbox" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("outbox"."updated_at" < now() - interval '7 days' AND "outbox"."status" IN ('delivered')));
--> statement-breakpoint
CREATE POLICY "outbox_retention_delete" ON "outbox" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("outbox"."updated_at" < now() - interval '7 days' AND "outbox"."status" IN ('delivered')));
--> statement-breakpoint
CREATE POLICY "notifications_retention_select" ON "notifications" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("notifications"."created_at" < now() - interval '90 days'));
--> statement-breakpoint
CREATE POLICY "notifications_retention_delete" ON "notifications" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("notifications"."created_at" < now() - interval '90 days'));
--> statement-breakpoint
CREATE POLICY "support_access_grants_retention_select" ON "support_access_grants" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("support_access_grants"."created_at" < now() - interval '3 years'));
--> statement-breakpoint
CREATE POLICY "support_access_grants_retention_delete" ON "support_access_grants" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND ("support_access_grants"."created_at" < now() - interval '3 years'));
-- END GENERATED
