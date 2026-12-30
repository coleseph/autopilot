-- T-950 part 4: the crawl fleet gets its own IAM-authenticated login, as the gmail fleet did in 0086.
-- Expand only: one new role, no change to any table or to any existing role's grants. It inherits
-- autopilot_worker and nothing else, so it cannot SET ROLE to another group. A separate login keeps
-- the crawl's sessions apart in pgaudit and lets a later step narrow its grants to the crawl tables
-- (company_boards, crawl_host_holds, crawl_board_events, the job write path) without touching the
-- general workers. Until that step, what confines the crawl to those tables is code: the crawl role
-- composes only the lane loops (apps/workers/src/runtime/boot-crawl.ts), and its task role holds no
-- bucket and no key (infra/test/crawl-service.test.ts).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_crawl_login') THEN
    CREATE ROLE autopilot_crawl_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_worker;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_crawl_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_crawl_login SET idle_in_transaction_session_timeout = '300s';
