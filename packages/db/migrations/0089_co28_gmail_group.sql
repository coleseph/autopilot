-- CO-28 expand (TM-INB-01): the Gmail fleet gets its own group role, `autopilot_gmail`, holding only
-- what the Gmail worker and the generic worker loop (scheduler, outbox dispatcher, worker slots, the
-- gateway's per-user budget and ledger) really use. Until now autopilot_gmail_login inherited all of
-- autopilot_worker, so a compromised Gmail task could read every table the general workers can.
--
-- Expand only. The login keeps autopilot_worker for now; a later contract migration removes that
-- membership once the Gmail fleet has run as autopilot_gmail alone. Nothing here changes an existing
-- role's grants or an existing policy. RLS policies name roles, so each table the Gmail role touches
-- gets a parallel `<name>_gmail` policy with the same USING and WITH CHECK; no other table gets one.
-- Privileges are verbs on tables (or EXECUTE on a definer function) and nothing else.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_gmail') THEN
    CREATE ROLE autopilot_gmail NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
GRANT autopilot_gmail TO autopilot_gmail_login;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_gmail;
--> statement-breakpoint
-- The Gmail worker's own tables (packages/inbox gmail/worker.ts through packages/db gmail.ts).
GRANT SELECT, UPDATE, DELETE ON "gmail_connections" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "email_events" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "undo_log" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "interview_items" TO autopilot_gmail;
--> statement-breakpoint
-- Generic worker loop: the outbox dispatcher claims and settles, the scheduler leases job rows, every
-- system scope writes its audit row, the gateway writes and sums the per-user ledger.
GRANT SELECT, INSERT, UPDATE ON "outbox" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "job_runs" TO autopilot_gmail;
--> statement-breakpoint
GRANT INSERT ON "audit_events" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT, INSERT ON "llm_calls" TO autopilot_gmail;
--> statement-breakpoint
-- T-728 email outcomes: the Gmail worker matches an employer email to the user's application and, in
-- active mode, moves it through the state machine. Reads are narrow columns; the only write to
-- applications is `state` (the state guard still demands app.state_transition set by applyTransition).
GRANT SELECT ("id", "company_id") ON "jobs" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT ("id", "name", "normalized_name") ON "companies" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT ON "applications" TO autopilot_gmail;
--> statement-breakpoint
GRANT UPDATE ("state") ON "applications" TO autopilot_gmail;
--> statement-breakpoint
GRANT UPDATE ("linked_application_id") ON "email_events" TO autopilot_gmail;
--> statement-breakpoint
GRANT SELECT, INSERT ON "application_events" TO autopilot_gmail;
--> statement-breakpoint
CREATE POLICY "gmail_connections_user_isolation_gmail" ON "gmail_connections" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "email_events_user_isolation_gmail" ON "email_events" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "undo_log_user_isolation_gmail" ON "undo_log" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "interview_items_user_isolation_gmail" ON "interview_items" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "applications_user_isolation_gmail" ON "applications" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "application_events_user_isolation_gmail" ON "application_events" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
-- applyTransition enqueues the move's side effects in the user's transaction (an email outcome can
-- announce itself), so the role may insert its own user's outbox rows, and only those.
CREATE POLICY "outbox_user_insert_gmail" ON "outbox" AS PERMISSIVE FOR INSERT TO autopilot_gmail
  WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
-- INSERT ... ON CONFLICT DO NOTHING RETURNING needs the row visible to the same user.
CREATE POLICY "outbox_user_select_gmail" ON "outbox" AS PERMISSIVE FOR SELECT TO autopilot_gmail
  USING (user_id = app_current_user_id());
--> statement-breakpoint
-- The drain policy names exactly the topics GMAIL_TOPICS lists (apps/workers roles.ts; a test keeps
-- the two equal). app.system_scope is caller-settable, so without the topic bound a compromised Gmail
-- task could read every user's payload and claim or settle the general fleet's rows. job_runs is
-- bound the same way to the Gmail poll.
CREATE POLICY "outbox_drain_gmail" ON "outbox" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (app_current_system_scope() = 'outbox_drain' AND topic IN ('gmail.sync', 'gmail.undo', 'gmail.disconnect'))
  WITH CHECK (app_current_system_scope() = 'outbox_drain' AND topic IN ('gmail.sync', 'gmail.undo', 'gmail.disconnect'));
--> statement-breakpoint
CREATE POLICY "job_runs_scheduler_gmail" ON "job_runs" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (app_current_system_scope() = 'job_scheduler' AND name = 'inbox.gmail_poll')
  WITH CHECK (app_current_system_scope() = 'job_scheduler' AND name = 'inbox.gmail_poll');
--> statement-breakpoint
CREATE POLICY "audit_events_system_insert_gmail" ON "audit_events" AS PERMISSIVE FOR INSERT TO autopilot_gmail
  WITH CHECK (user_id IS NULL AND app_current_system_scope() IS NOT NULL);
--> statement-breakpoint
CREATE POLICY "audit_events_user_insert_gmail" ON "audit_events" AS PERMISSIVE FOR INSERT TO autopilot_gmail
  WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "llm_calls_user_isolation_gmail" ON "llm_calls" AS PERMISSIVE FOR ALL TO autopilot_gmail
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
-- Definer functions: execute only. The scheduler's due list, the worker-slot lease, and the per-user
-- budget hold (never the shared variants).
GRANT EXECUTE ON FUNCTION app_gmail_due_syncs(integer, integer) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_acquire(text, text, integer, integer) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_renew(text, integer, uuid, integer) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_release(text, integer, uuid) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_sweep_claim(text, text, integer) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_worker_slot_sweep_finish(text, integer, uuid) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_reserve(text, bigint, bigint, bigint) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_settle(uuid, bigint) TO autopilot_gmail;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION llm_budget_release(uuid) TO autopilot_gmail;
