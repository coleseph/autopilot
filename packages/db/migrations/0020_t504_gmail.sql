ALTER TABLE "gmail_connections" ADD COLUMN "history_cursor" text;--> statement-breakpoint
ALTER TABLE "gmail_connections" ADD COLUMN "last_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gmail_connections" ADD COLUMN "last_push_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "gmail_connections_user_key" ON "gmail_connections" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gmail_connections_mailbox_key" ON "gmail_connections" USING btree (lower("email"));--> statement-breakpoint
ALTER TABLE "gmail_connections" ADD CONSTRAINT "gmail_connections_cursor_ck" CHECK ("gmail_connections"."history_cursor" ~ '^[0-9]{1,20}$');--> statement-breakpoint
-- T-504: analytics may read the new S1 columns; comments feed the classification drift test.
GRANT SELECT ("history_cursor", "last_sync_at", "last_push_at") ON "gmail_connections" TO autopilot_analytics;--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."history_cursor" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."last_sync_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "gmail_connections"."last_push_at" IS 'class=S1 flags=';--> statement-breakpoint
-- Two cross-user questions, answered without a cross-user policy for app or worker roles:
-- how many mailboxes are connected (the unverified-app cap of 100, D-04), and which user owns
-- a mailbox address (Pub/Sub push carries only the address, TM-INB-06; and one mailbox per
-- account, AB-06). Both are SECURITY DEFINER functions that open a narrow owner-only policy
-- for the duration of the call, like app_auth_user_id in 0010.
--
-- Gate rule (repo-wide, DEFINER_GATES in packages/db/src/definer-gates.int.test.ts): any caller can
-- set a custom GUC such as app.gmail_lookup, and the gate policies apply inside every
-- migrator-owned SECURITY DEFINER function. So every definer function pins every gate to '' with
-- a function-level SET; its own set_config(..., true) still opens its gate inside the call, and the
-- pins are restored on exit. Functions that call set_config are VOLATILE.
CREATE OR REPLACE FUNCTION app_gmail_connection_count() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM set_config('app.gmail_lookup', 'on', true);
  SELECT count(*)::integer INTO v_count FROM "gmail_connections";
  PERFORM set_config('app.gmail_lookup', '', true);
  RETURN v_count;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_gmail_mailbox_owner(p_email text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  PERFORM set_config('app.gmail_lookup', 'on', true);
  SELECT "user_id" INTO v_user FROM "gmail_connections" WHERE lower("email") = lower(p_email) LIMIT 1;
  PERFORM set_config('app.gmail_lookup', '', true);
  RETURN v_user;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_gmail_connection_count() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_gmail_mailbox_owner(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_gmail_connection_count() TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_gmail_mailbox_owner(text) TO autopilot_app, autopilot_worker;--> statement-breakpoint
CREATE POLICY "gmail_connections_lookup" ON "gmail_connections" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.gmail_lookup', true) = 'on');
--> statement-breakpoint
-- Polling fallback and watch renewal (T-504): which connected users are due a sync. Returns user ids
-- only; the worker then syncs each one under its own user-subject scope (gmail_sync).
CREATE OR REPLACE FUNCTION app_gmail_due_syncs(p_stale_seconds integer, p_limit integer) RETURNS SETOF uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
AS $$
BEGIN
  PERFORM set_config('app.gmail_lookup', 'on', true);
  RETURN QUERY
    SELECT "user_id" FROM "gmail_connections"
    WHERE "status" = 'active'
      AND ("last_sync_at" IS NULL
        OR "last_sync_at" < now() - make_interval(secs => greatest(p_stale_seconds, 60))
        OR "watch_expires_at" IS NULL
        OR "watch_expires_at" < now() + interval '1 day')
    ORDER BY "last_sync_at" NULLS FIRST
    LIMIT least(greatest(p_limit, 1), 500);
  PERFORM set_config('app.gmail_lookup', '', true);
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_gmail_due_syncs(integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_gmail_due_syncs(integer, integer) TO autopilot_worker;
--> statement-breakpoint
-- Retrofit the gate pins onto the definer functions from earlier migrations (0007, 0010, 0016).
-- The support functions (0016) own the support gates and set them on purpose, so they pin only the
-- lookup gates here.
ALTER FUNCTION app_auth_user_id(text) VOLATILE SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer)
  SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION app_support_authorize(uuid, uuid, text) SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_read_account(uuid, uuid) SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_read_applications_summary(uuid, uuid) SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_read_inbox_summary(uuid, uuid) SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_read_agent_activity(uuid, uuid) SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_read_profile_structure(uuid, uuid) SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_list_grants() SET app.gmail_lookup = '' SET app.auth_lookup = '';--> statement-breakpoint
ALTER FUNCTION support_revoke_sessions(uuid, text) SET app.gmail_lookup = '' SET app.auth_lookup = '';
