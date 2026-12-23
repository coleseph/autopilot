-- T-702 part 2 (docs/design/T-702.md section 6): one IAM-authenticated login per service. Until now
-- the group roles (autopilot_app, autopilot_worker, autopilot_support) were NOLOGIN, so no task could
-- connect at all. Expand only: new roles, no change to any table or grant of an existing role.
--
-- Each login inherits its group role and nothing else, so it cannot SET ROLE to another group. Infra
-- grants rds_iam on RDS (guarded below: the role exists only there), and no login has a password.
-- Postgres applies a role's own settings to sessions that log in AS that role, never to group
-- members, so the safety settings live on the logins.
--
-- The privacy fleet gets its own login although it shares autopilot_worker: ADR-0026 splits the
-- two services in IAM (the DEK unwrap), and a separate login lets a later item narrow its grants
-- without touching the general workers.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_app_login') THEN
    CREATE ROLE autopilot_app_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_app;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_worker_login') THEN
    CREATE ROLE autopilot_worker_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_worker;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_privacy_login') THEN
    CREATE ROLE autopilot_privacy_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_worker;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_support_login') THEN
    CREATE ROLE autopilot_support_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_support;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_app_login, autopilot_worker_login, autopilot_privacy_login, autopilot_support_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_app_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_app_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
ALTER ROLE autopilot_support_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_support_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
ALTER ROLE autopilot_worker_login SET idle_in_transaction_session_timeout = '300s';
--> statement-breakpoint
ALTER ROLE autopilot_privacy_login SET idle_in_transaction_session_timeout = '300s';
