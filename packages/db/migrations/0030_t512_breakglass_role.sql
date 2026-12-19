-- T-512 part 2c-1: the break-glass database role (docs/design/T-512.md section 6). It is a read-only group role.
-- The IAM-authenticated login that the break-glass broker hands out is a member of it (docs/runbooks/infra.md).
-- It reads, per table, only columns that the classification comments mark S0, S1 or S2 and that carry none of the
-- E, K, H or N flags: so S3, encrypted, keyed-hash, credential and never-to-a-model columns stay out of reach.
-- It writes nothing, and every statement is logged by pgaudit under this role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_breakglass') THEN
    CREATE ROLE autopilot_breakglass NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_breakglass;
--> statement-breakpoint
ALTER ROLE autopilot_breakglass SET default_transaction_read_only = 'on';
--> statement-breakpoint
ALTER ROLE autopilot_breakglass SET statement_timeout = '60s';
--> statement-breakpoint
ALTER ROLE autopilot_breakglass SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
ALTER ROLE autopilot_breakglass SET pgaudit.log = 'read,write,ddl,role';
--> statement-breakpoint
-- Grants the role its readable columns on every classified table and a SELECT policy where row security is on.
-- Idempotent. A table created later is invisible to break-glass (fail closed) until a migration calls this again.
CREATE OR REPLACE FUNCTION app_breakglass_cover() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  t record;
  cols text;
  n integer := 0;
BEGIN
  FOR t IN
    SELECT c.oid, c.relname, c.relrowsecurity
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relkind = 'r' AND obj_description(c.oid, 'pg_class') ~ '^owner='
    ORDER BY c.relname
  LOOP
    SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) INTO cols
    FROM pg_attribute a
    WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
      AND col_description(t.oid, a.attnum) ~ '^class=S[012] flags=[FUP]*$';
    EXECUTE format('REVOKE ALL ON %I FROM autopilot_breakglass', t.relname);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t.relname || '_breakglass_read', t.relname);
    IF cols IS NULL THEN CONTINUE; END IF;
    EXECUTE format('GRANT SELECT (%s) ON %I TO autopilot_breakglass', cols, t.relname);
    IF t.relrowsecurity THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO autopilot_breakglass USING (true)',
        t.relname || '_breakglass_read', t.relname);
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_breakglass_cover() FROM PUBLIC;
--> statement-breakpoint
SELECT app_breakglass_cover();
