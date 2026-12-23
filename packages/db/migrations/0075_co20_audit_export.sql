-- CO-20 (TM-OBS-02 second half): audit_events and staff_audit_events are copied to an Object Lock
-- store. This is the database side. Expand only.
--
-- 1. user_audit_salts: one random 32-byte salt per user (column default: SHA-256 of two random uuids, so no
--    extension is needed; never set by any role). The
--    export replaces every user id with HMAC-SHA256(salt, id), so the locked copy names a user only
--    by a pseudonym. The row is deleted with the account (ON DELETE CASCADE), after which nobody
--    can recompute the pseudonym. The table has no grant for the app, worker or analytics roles:
--    only the definer functions below (owned by the migrator role) read it, behind the gate
--    app.audit_export, and the pseudonym is computed inside the database, so the salt never leaves.
-- 2. audit_export_cursor: one row per stream (audit, staff) with the position the export reached
--    (created_at, id), the SHA-256 of the last exported object (the prev_sha256 chain) and a
--    sequence number. It holds no user data. The worker has no DML on it: app_audit_export_advance
--    moves it, fenced on the expected old seq, so two writers cannot both advance it.
-- 3. audit_export_days: exported row counts per stream and UTC day, for the daily reconciliation
--    (app_audit_export_reconcile compares them with the table; a row that committed after the lag
--    window and was therefore skipped shows up as a day with more rows in the table than exported).
-- 4. The functions. app_audit_export_cursor reports the position and the age of the oldest eligible
--    row not yet exported; app_audit_export_batch returns the next rows as ready-to-write JSON
--    lines (allowlisted columns only, never ip_hash; every uuid that is a user id replaced by its
--    pseudonym, every uuid of a user that no longer exists replaced by '[erased]' where the field is
--    about a user). All three pin every gate and set only app.audit_export.
-- The index lets the export walk audit_events in (created_at, id) order. The table is small before
-- launch; on a large table build it concurrently outside a migration.
CREATE TABLE "user_audit_salts" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"salt" "bytea" DEFAULT sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_audit_salts_user_id_unique" UNIQUE ("user_id"),
	CONSTRAINT "user_audit_salts_len_ck" CHECK (octet_length("salt") = 32)
);
--> statement-breakpoint
ALTER TABLE "user_audit_salts" ADD CONSTRAINT "user_audit_salts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "audit_export_cursor" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"stream" text NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"after_created_at" timestamp with time zone,
	"after_id" uuid,
	"last_sha256" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_export_cursor_stream_unique" UNIQUE ("stream"),
	CONSTRAINT "audit_export_cursor_stream_ck" CHECK ("stream" IN ('audit', 'staff')),
	CONSTRAINT "audit_export_cursor_sha_ck" CHECK ("last_sha256" IS NULL OR "last_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "audit_export_days" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"stream" text NOT NULL,
	"day" date NOT NULL,
	"row_count" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_export_days_stream_ck" CHECK ("stream" IN ('audit', 'staff')),
	CONSTRAINT "audit_export_days_count_ck" CHECK ("row_count" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_export_days_key" ON "audit_export_days" USING btree ("stream","day");
--> statement-breakpoint
INSERT INTO "audit_export_cursor" ("stream") VALUES ('audit'), ('staff');
--> statement-breakpoint
CREATE TRIGGER "user_audit_salts_set_updated_at" BEFORE UPDATE ON "user_audit_salts" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "audit_export_cursor_set_updated_at" BEFORE UPDATE ON "audit_export_cursor" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "audit_export_days_set_updated_at" BEFORE UPDATE ON "audit_export_days" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();
--> statement-breakpoint
CREATE INDEX "audit_events_export_idx" ON "audit_events" USING btree ("created_at","id");
--> statement-breakpoint
CREATE INDEX "staff_audit_events_export_idx" ON "staff_audit_events" USING btree ("created_at","id");
--> statement-breakpoint
-- The salt table is keyed by user but system-owned (no end-user access): row level security on, one policy, for the migrator role, open only
-- while an export function runs. No other role has a grant or a policy.
ALTER TABLE "user_audit_salts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "user_audit_salts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "user_audit_salts_export" ON "user_audit_salts" FOR ALL TO autopilot_migrator
  USING (current_setting('app.audit_export', true) = 'on')
  WITH CHECK (current_setting('app.audit_export', true) = 'on');
--> statement-breakpoint
GRANT SELECT, INSERT ON "user_audit_salts" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "audit_export_cursor" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "audit_export_days" TO autopilot_migrator;
--> statement-breakpoint
-- The export reads these columns only (never ip_hash), and only while its gate is open.
GRANT SELECT ("id", "user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id", "created_at")
  ON "audit_events" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "audit_events_export" ON "audit_events" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.audit_export', true) = 'on');
--> statement-breakpoint
CREATE POLICY "users_audit_export" ON "users" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.audit_export', true) = 'on');
--> statement-breakpoint
COMMENT ON TABLE "user_audit_salts" IS 'owner=system item=CO-20';
--> statement-breakpoint
COMMENT ON TABLE "audit_export_cursor" IS 'owner=system item=CO-20';
--> statement-breakpoint
COMMENT ON TABLE "audit_export_days" IS 'owner=system item=CO-20';
--> statement-breakpoint
COMMENT ON COLUMN "user_audit_salts"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_audit_salts"."user_id" IS 'class=S1 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_audit_salts"."salt" IS 'class=S2 flags=N';
--> statement-breakpoint
COMMENT ON COLUMN "user_audit_salts"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "user_audit_salts"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."stream" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."seq" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."after_created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."after_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."last_sha256" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_cursor"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_days"."id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_days"."stream" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_days"."day" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_days"."row_count" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_days"."created_at" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "audit_export_days"."updated_at" IS 'class=S0 flags=';
--> statement-breakpoint
-- HMAC-SHA-256 (RFC 2104) in SQL on the built-in sha256, so the export needs no extension. Keys up to 64 bytes.
CREATE FUNCTION app_audit_hmac(p_key bytea, p_msg bytea)
  RETURNS bytea
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
DECLARE
  k bytea;
  ipad bytea;
  opad bytea;
  i integer;
BEGIN
  IF p_key IS NULL OR p_msg IS NULL OR octet_length(p_key) > 64 THEN
    RAISE EXCEPTION 'bad hmac input' USING ERRCODE = 'check_violation';
  END IF;
  k := p_key || decode(repeat('00', 64 - octet_length(p_key)), 'hex');
  ipad := k;
  opad := k;
  FOR i IN 0..63 LOOP
    ipad := set_byte(ipad, i, get_byte(k, i) # 54);
    opad := set_byte(opad, i, get_byte(k, i) # 92);
  END LOOP;
  RETURN sha256(opad || sha256(ipad || p_msg));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_hmac(bytea, bytea) FROM PUBLIC;
--> statement-breakpoint
ALTER FUNCTION app_audit_hmac(bytea, bytea) OWNER TO autopilot_migrator;
--> statement-breakpoint
-- The pseudonym of every user id found in a text. A uuid of an existing user becomes
-- 'u_' || the first 32 hex of HMAC-SHA256(salt, lower(uuid)); the salt row is made on first use. A uuid
-- that is not an existing user stays as it is, or becomes '[erased]' when `p_force` says the field is
-- about a user (the account is gone, so the id must not survive in the locked copy).
-- Plain function: it runs with the privileges of the definer function that calls it.
CREATE FUNCTION app_audit_pseudo(p_text text, p_force boolean)
  RETURNS text
  LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_out text := p_text;
  m text;
  v_salt bytea;
BEGIN
  IF p_text IS NULL THEN RETURN NULL; END IF;
  FOR m IN
    SELECT DISTINCT lower(x[1])
      FROM regexp_matches(p_text, '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})', 'g') AS x
  LOOP
    INSERT INTO "user_audit_salts" ("user_id") SELECT u."id" FROM "users" u WHERE u."id" = m::uuid
      ON CONFLICT ("user_id") DO NOTHING;
    SELECT s."salt" INTO v_salt FROM "user_audit_salts" s WHERE s."user_id" = m::uuid;
    IF FOUND THEN
      v_out := regexp_replace(v_out, m, 'u_' || left(encode(app_audit_hmac(v_salt, convert_to(m, 'UTF8')), 'hex'), 32), 'gi');
    ELSIF p_force THEN
      v_out := regexp_replace(v_out, m, '[erased]', 'gi');
    END IF;
  END LOOP;
  RETURN v_out;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_pseudo(text, boolean) FROM PUBLIC;
--> statement-breakpoint
ALTER FUNCTION app_audit_pseudo(text, boolean) OWNER TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_audit_export_cursor(p_stream text, p_lag_seconds integer)
  RETURNS TABLE (seq bigint, last_sha256 text, oldest_pending_seconds integer)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = '' SET app.audit_export = ''
AS $$
#variable_conflict use_column
DECLARE
  c audit_export_cursor%ROWTYPE;
  v_oldest timestamptz;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'audit_export' THEN
    RAISE EXCEPTION 'audit export needs system scope audit_export and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_stream IS NULL OR p_stream NOT IN ('audit', 'staff') OR p_lag_seconds IS NULL OR p_lag_seconds < 0 OR p_lag_seconds > 86400 THEN
    RAISE EXCEPTION 'bad stream or lag' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.audit_export', 'on', true);
  SELECT * INTO c FROM "audit_export_cursor" t WHERE t."stream" = p_stream;
  IF p_stream = 'audit' THEN
    SELECT e."created_at" INTO v_oldest FROM "audit_events" e
     WHERE e."created_at" <= now() - make_interval(secs => p_lag_seconds)
       AND (c.after_created_at IS NULL OR (e."created_at", e."id") > (c.after_created_at, c.after_id))
     ORDER BY e."created_at", e."id" LIMIT 1;
  ELSE
    SELECT e."created_at" INTO v_oldest FROM "staff_audit_events" e
     WHERE e."created_at" <= now() - make_interval(secs => p_lag_seconds)
       AND (c.after_created_at IS NULL OR (e."created_at", e."id") > (c.after_created_at, c.after_id))
     ORDER BY e."created_at", e."id" LIMIT 1;
  END IF;
  PERFORM set_config('app.audit_export', '', true);
  RETURN QUERY SELECT c.seq, c.last_sha256,
    CASE WHEN v_oldest IS NULL THEN 0 ELSE greatest(0, extract(epoch FROM now() - v_oldest)::integer) END;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_audit_export_cursor(text, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_audit_export_batch(p_stream text, p_limit integer, p_lag_seconds integer)
  RETURNS TABLE (id uuid, at text, line jsonb)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = '' SET app.audit_export = ''
AS $$
#variable_conflict use_column
DECLARE
  c audit_export_cursor%ROWTYPE;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'audit_export' THEN
    RAISE EXCEPTION 'audit export needs system scope audit_export and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_stream IS NULL OR p_stream NOT IN ('audit', 'staff') OR p_lag_seconds IS NULL OR p_lag_seconds < 0 OR p_lag_seconds > 86400
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'bad stream, limit or lag' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.audit_export', 'on', true);
  SELECT * INTO c FROM "audit_export_cursor" t WHERE t."stream" = p_stream;
  IF p_stream = 'audit' THEN
    RETURN QUERY
    WITH rows AS (
      SELECT e."id", e."user_id", e."actor", e."action", e."target_type", e."target_id", e."reason", e."trace_id", e."created_at"
        FROM "audit_events" e
       WHERE e."created_at" <= now() - make_interval(secs => p_lag_seconds)
         AND (c.after_created_at IS NULL OR (e."created_at", e."id") > (c.after_created_at, c.after_id))
       ORDER BY e."created_at", e."id" LIMIT p_limit)
    SELECT r."id",
           to_char(r."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           jsonb_build_object(
             'v', 1, 'stream', 'audit', 'id', r."id",
             'at', to_char(r."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
             'subject', CASE WHEN r."user_id" IS NULL THEN NULL ELSE app_audit_pseudo(r."user_id"::text, true) END,
             'actor', app_audit_pseudo(r."actor", r."actor" LIKE 'user:%'),
             'action', r."action", 'target_type', r."target_type",
             'target_id', app_audit_pseudo(r."target_id", r."target_type" = 'user'),
             'reason', app_audit_pseudo(r."reason", true), 'trace_id', r."trace_id")
      FROM rows r ORDER BY r."created_at", r."id";
  ELSE
    RETURN QUERY
    WITH rows AS (
      SELECT e."id", e."staff_user_id", e."action", e."detail", e."trace_id", e."created_at"
        FROM "staff_audit_events" e
       WHERE e."created_at" <= now() - make_interval(secs => p_lag_seconds)
         AND (c.after_created_at IS NULL OR (e."created_at", e."id") > (c.after_created_at, c.after_id))
       ORDER BY e."created_at", e."id" LIMIT p_limit)
    SELECT r."id",
           to_char(r."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           jsonb_build_object(
             'v', 1, 'stream', 'staff', 'id', r."id",
             'at', to_char(r."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
             'staff_user_id', r."staff_user_id", 'action', r."action",
             'detail', app_audit_pseudo(r."detail", true), 'trace_id', r."trace_id")
      FROM rows r ORDER BY r."created_at", r."id";
  END IF;
  PERFORM set_config('app.audit_export', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_audit_export_batch(text, integer, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
-- Moves the cursor after a batch was written. Returns false (and changes nothing) when the cursor is
-- no longer at `p_expected_seq`: another writer advanced it, so this one must stop.
CREATE FUNCTION app_audit_export_advance(p_stream text, p_expected_seq bigint, p_after_at text, p_after_id uuid,
                                         p_sha256 text, p_days jsonb)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = '' SET app.audit_export = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'audit_export' THEN
    RAISE EXCEPTION 'audit export needs system scope audit_export and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_stream IS NULL OR p_stream NOT IN ('audit', 'staff') OR p_expected_seq IS NULL OR p_expected_seq < 0
     OR p_after_at IS NULL OR p_after_id IS NULL OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_days IS NULL OR jsonb_typeof(p_days) <> 'object' THEN
    RAISE EXCEPTION 'bad cursor move' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.audit_export', 'on', true);
  UPDATE "audit_export_cursor" t
     SET "seq" = t."seq" + 1, "after_created_at" = p_after_at::timestamptz, "after_id" = p_after_id,
         "last_sha256" = p_sha256
   WHERE t."stream" = p_stream AND t."seq" = p_expected_seq;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    INSERT INTO "audit_export_days" ("stream", "day", "row_count")
    SELECT p_stream, k.key::date, k.value::bigint FROM jsonb_each_text(p_days) k
    ON CONFLICT ("stream", "day") DO UPDATE SET "row_count" = "audit_export_days"."row_count" + EXCLUDED."row_count";
  END IF;
  PERFORM set_config('app.audit_export', '', true);
  RETURN v_n = 1;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_audit_export_advance(text, bigint, text, uuid, text, jsonb) OWNER TO autopilot_migrator;
--> statement-breakpoint
-- Days (UTC, the last `p_days`, fully behind the cursor) whose table has more rows than were exported.
-- A day with fewer rows in the table is normal (account deletion removes a user's rows) and not reported.
CREATE FUNCTION app_audit_export_reconcile(p_stream text, p_days integer)
  RETURNS TABLE (day date, db_rows bigint, exported_rows bigint)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.match_fanout = '' SET app.enrich_demand = ''
  SET app.ops_metrics = '' SET app.audit_export = ''
AS $$
#variable_conflict use_column
DECLARE
  c audit_export_cursor%ROWTYPE;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'audit_export' THEN
    RAISE EXCEPTION 'audit export needs system scope audit_export and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_stream IS NULL OR p_stream NOT IN ('audit', 'staff') OR p_days IS NULL OR p_days < 1 OR p_days > 60 THEN
    RAISE EXCEPTION 'bad stream or days' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.audit_export', 'on', true);
  SELECT * INTO c FROM "audit_export_cursor" t WHERE t."stream" = p_stream;
  IF c.after_created_at IS NULL THEN
    PERFORM set_config('app.audit_export', '', true);
    RETURN;
  END IF;
  IF p_stream = 'audit' THEN
    RETURN QUERY
    SELECT t.d, t.n, t.x FROM (
      SELECT g.d::date AS d,
             (SELECT count(*) FROM "audit_events" e
               WHERE (e."created_at" AT TIME ZONE 'UTC')::date = g.d::date
                 AND (e."created_at", e."id") <= (c.after_created_at, c.after_id))::bigint AS n,
             coalesce((SELECT x."row_count" FROM "audit_export_days" x
                        WHERE x."stream" = 'audit' AND x."day" = g.d::date), 0)::bigint AS x
        FROM generate_series((c.after_created_at AT TIME ZONE 'UTC')::date - p_days,
                             (c.after_created_at AT TIME ZONE 'UTC')::date - 1, interval '1 day') g(d)) t
     WHERE t.n > t.x ORDER BY t.d;
  ELSE
    RETURN QUERY
    SELECT t.d, t.n, t.x FROM (
      SELECT g.d::date AS d,
             (SELECT count(*) FROM "staff_audit_events" e
               WHERE (e."created_at" AT TIME ZONE 'UTC')::date = g.d::date
                 AND (e."created_at", e."id") <= (c.after_created_at, c.after_id))::bigint AS n,
             coalesce((SELECT x."row_count" FROM "audit_export_days" x
                        WHERE x."stream" = 'staff' AND x."day" = g.d::date), 0)::bigint AS x
        FROM generate_series((c.after_created_at AT TIME ZONE 'UTC')::date - p_days,
                             (c.after_created_at AT TIME ZONE 'UTC')::date - 1, interval '1 day') g(d)) t
     WHERE t.n > t.x ORDER BY t.d;
  END IF;
  PERFORM set_config('app.audit_export', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_audit_export_reconcile(text, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_export_cursor(text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_export_batch(text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_export_advance(text, bigint, text, uuid, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_audit_export_reconcile(text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audit_export_cursor(text, integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audit_export_batch(text, integer, integer) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audit_export_advance(text, bigint, text, uuid, text, jsonb) TO autopilot_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_audit_export_reconcile(text, integer) TO autopilot_worker;
--> statement-breakpoint
-- Every other definer function pins the new gate, as the catalog test requires.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND p.proname NOT IN ('app_audit_export_cursor', 'app_audit_export_batch', 'app_audit_export_advance', 'app_audit_export_reconcile')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.audit_export = ''''', r.fn);
  END LOOP;
END $$;
