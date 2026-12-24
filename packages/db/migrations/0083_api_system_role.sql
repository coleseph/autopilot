-- T-702 follow-up (launch blocker, expand only): system scopes for the API login.
--
-- `autopilot_app_login` is a member of `autopilot_app` only (0057), so the API's
-- `withSystemTx` (SET ROLE autopilot_worker) failed with 42501 on RDS. Making the login a worker
-- member was rejected: `app.system_scope` is caller-settable, so every worker scope (retention_purge,
-- deletion_scheduler, outbox_drain, ...) would open to the API. This adds a NOLOGIN group,
-- `autopilot_api_system`, that can act under only the scopes the API really uses:
--   account_deletion, audit_auth_anon, auth_identity, billing_customer_lookup, billing_sync,
--   contact_optout, gmail_mailbox_lookup, gmail_sync, notification_unsubscribe
-- (packages/db/src/tx.ts API_SYSTEM_SCOPES; the catalog test api-system-role.int.test.ts keeps the
-- two lists in step).
--
-- The group is a member of autopilot_app (user-keyed policies and grants come from there, so it
-- holds nothing the API login lacks) and adds only: policies, table grants and EXECUTE for the
-- worker-only objects those scopes touch. Worker policies are untouched. The login holds the group
-- WITH INHERIT FALSE, SET TRUE (PG16): it can SET ROLE into it but never uses it implicitly.
-- No definer function is added, so there is no gate to pin.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_api_system') THEN
    CREATE ROLE autopilot_api_system NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT autopilot_app TO autopilot_api_system;
GRANT USAGE ON SCHEMA public TO autopilot_api_system;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_app_login') THEN
    GRANT autopilot_api_system TO autopilot_app_login WITH INHERIT FALSE, SET TRUE;
  END IF;
END
$$;

-- account_deletion: the user's deletion request (the table is worker-only for ordinary scopes).
GRANT SELECT, INSERT, UPDATE ON deletion_requests TO autopilot_api_system;
CREATE POLICY deletion_requests_api_account_deletion ON deletion_requests
  FOR ALL TO autopilot_api_system
  USING (app_current_system_scope() = 'account_deletion' AND user_id = app_current_user_id())
  WITH CHECK (app_current_system_scope() = 'account_deletion' AND user_id = app_current_user_id());

-- billing_sync: Stripe-driven plan and card state for one user.
GRANT SELECT, INSERT, UPDATE, DELETE ON billing_customers TO autopilot_api_system;
CREATE POLICY billing_customers_api_sync ON billing_customers
  FOR ALL TO autopilot_api_system
  USING (app_current_system_scope() = 'billing_sync' AND user_id = app_current_user_id())
  WITH CHECK (app_current_system_scope() = 'billing_sync' AND user_id = app_current_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON payment_fingerprints TO autopilot_api_system;
CREATE POLICY payment_fingerprints_api_sync_write ON payment_fingerprints
  FOR ALL TO autopilot_api_system
  USING (app_current_system_scope() = 'billing_sync' AND user_id = app_current_user_id())
  WITH CHECK (app_current_system_scope() = 'billing_sync' AND user_id = app_current_user_id());

GRANT SELECT ON billing_card_exceptions TO autopilot_api_system;
CREATE POLICY billing_card_exceptions_api_sync_read ON billing_card_exceptions
  FOR SELECT TO autopilot_api_system
  USING (app_current_system_scope() = 'billing_sync' AND user_id = app_current_user_id());

-- Subjectless scopes write their `system_scope.use` row (and auth events) with no user.
CREATE POLICY audit_events_api_system_insert ON audit_events
  FOR INSERT TO autopilot_api_system
  WITH CHECK (
    user_id IS NULL
    AND app_current_system_scope() IN (
      'audit_auth_anon', 'auth_identity', 'billing_customer_lookup', 'contact_optout',
      'gmail_mailbox_lookup', 'notification_unsubscribe'
    )
  );

-- EXECUTE on exactly the worker-only definers the API calls under those scopes. The ones the app
-- role already holds (app_contact_*, app_gmail_mailbox_owner) are inherited.
GRANT EXECUTE ON FUNCTION app_auth_user_id(text) TO autopilot_api_system;
GRANT EXECUTE ON FUNCTION app_billing_customer_user(text) TO autopilot_api_system;
GRANT EXECUTE ON FUNCTION app_card_active_elsewhere(bytea, uuid) TO autopilot_api_system;
GRANT EXECUTE ON FUNCTION app_card_active_elsewhere(bytea[], uuid) TO autopilot_api_system;
GRANT EXECUTE ON FUNCTION notify_unsubscribe(bytea, text) TO autopilot_api_system;
