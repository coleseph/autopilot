-- T-101 prelude: extensions, roles and helper functions used by later migrations.
-- Roles are NOLOGIN groups. Login users are created by infrastructure (T-006) and granted
-- membership; passwords never live in migrations.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
DO $$
BEGIN
  -- app: request handlers; subject to RLS, no BYPASSRLS.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_app') THEN
    CREATE ROLE autopilot_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  -- worker: background jobs; subject to RLS, writes global reference data.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_worker') THEN
    CREATE ROLE autopilot_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  -- migrator: owns the schema and runs migrations; not used by app or worker code.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_migrator') THEN
    CREATE ROLE autopilot_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  -- analytics: read-only, never sees E/K/H or S3 columns (column-level grants).
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_analytics') THEN
    CREATE ROLE autopilot_analytics NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_app, autopilot_worker, autopilot_analytics;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA public TO autopilot_migrator;
--> statement-breakpoint
-- UUID v7 (RFC 9562): 48-bit Unix ms timestamp, version 7, variant 10, random rest.
CREATE OR REPLACE FUNCTION uuid_generate_v7() RETURNS uuid
LANGUAGE plpgsql VOLATILE PARALLEL SAFE SET search_path = public, pg_temp AS $$
DECLARE
  b bytea := uuid_send(gen_random_uuid());
  ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  b := overlay(b PLACING substring(int8send(ms) FROM 3) FROM 1 FOR 6);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);
  RETURN encode(b, 'hex')::uuid;
END
$$;
--> statement-breakpoint
-- The request's user, set per transaction by withUserTx (T-102). NULL when unset, so RLS returns no rows.
CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public, pg_temp AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_set_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Append-only tables (TM-DB-02). UPDATE and TRUNCATE are always rejected. DELETE is allowed only
-- when it comes from a foreign-key cascade (trigger depth > 1), i.e. from deleting the users row,
-- which only the worker role may do (account deletion, T-210). Direct DELETEs are rejected.
CREATE OR REPLACE FUNCTION app_reject_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% on append-only table % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
-- S3 intents (EEO, veteran, disability, criminal, DOB, IDs) may only be stored in enc_value.
CREATE OR REPLACE FUNCTION app_reject_plaintext_s3() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.value IS NOT NULL AND EXISTS (
    SELECT 1 FROM question_intents qi WHERE qi.id = NEW.intent_id AND qi.sensitivity = 'S3'
  ) THEN
    RAISE EXCEPTION 'S3 intent answers must be stored encrypted in enc_value'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
