-- CO-18 (TM-INB-01): the gmail worker fleet gets its own IAM-authenticated login, as the privacy
-- fleet did in 0057. Expand only: one new role, no change to any table or to any existing role's
-- grants. It inherits autopilot_worker and nothing else, so it cannot SET ROLE to another group; a
-- separate login keeps its sessions apart in pgaudit and lets CO-28 narrow its grants later without
-- touching the general workers.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_gmail_login') THEN
    CREATE ROLE autopilot_gmail_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_worker;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_gmail_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_gmail_login SET idle_in_transaction_session_timeout = '300s';
