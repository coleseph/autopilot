-- T-865 part 2 (docs/design/T-865.md D7): the role that counts open roles for visitors without an
-- account. Expand only: one new role and one grant.
--
-- autopilot_start_count (NOLOGIN, NOBYPASSRLS) may SELECT start_roles and nothing else: no other
-- table, no sequence, no function. The API's login may SET ROLE to it and never inherits it, as with
-- autopilot_guest (0137). withStartCountTx opens a read-only transaction, switches to it and sets a
-- two second statement limit. start_roles is public data about postings (S0): it holds nothing a
-- visitor said, and the query that reads it is given titles, place ids and a pay figure only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_start_count') THEN
    CREATE ROLE autopilot_start_count NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_app_login') THEN
    GRANT autopilot_start_count TO autopilot_app_login WITH INHERIT FALSE, SET TRUE;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_start_count;
--> statement-breakpoint
GRANT SELECT ON "start_roles" TO autopilot_start_count;
