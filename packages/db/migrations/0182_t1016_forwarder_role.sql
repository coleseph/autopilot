-- T-1016 part 2c (docs/design/T-1016.md sections 2 D1, 3 and 4): the forwarder's own role, and the two
-- functions only it may call. Expand only.
--
-- - autopilot_forward and its login: the one service that sends. The person's own rows only, in the
--   system scope `mail_forward`; it reads no application, job, answer or model table.
-- - app_mail_forward_claim(limit): takes what is due for anyone, in this order: sign-in mail, released
--   mail, then by age. sets a 3-minute lease, raises `tries`, and returns ids
--   and the form only: no address, no sender, no text.
-- - app_mail_forward_owner(message_id): whose a row is, for an event of SES.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_forward') THEN
    CREATE ROLE autopilot_forward NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'autopilot_forward_login') THEN
    CREATE ROLE autopilot_forward_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT IN ROLE autopilot_forward;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO autopilot_forward_login;
  END IF;
END $$;
--> statement-breakpoint
ALTER ROLE autopilot_forward_login SET statement_timeout = '30s';
--> statement-breakpoint
ALTER ROLE autopilot_forward_login SET idle_in_transaction_session_timeout = '60s';
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO autopilot_forward;
--> statement-breakpoint
-- What it reads and writes, table by table (design section 3, "Who may do what").
GRANT SELECT ON "inbound_messages" TO autopilot_forward;
--> statement-breakpoint
GRANT UPDATE ("state", "held_reason", "object_key") ON "inbound_messages" TO autopilot_forward;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "category", "sender_domain") ON "email_events" TO autopilot_forward;
--> statement-breakpoint
GRANT SELECT ("id", "email", "email_verified_at") ON "users" TO autopilot_forward;
--> statement-breakpoint
-- The kill switch (`mail.forward.kill`), read before every send.
GRANT SELECT ON "feature_flags" TO autopilot_forward;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "mail_forwards" TO autopilot_forward;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "mail_destinations" TO autopilot_forward;
--> statement-breakpoint
GRANT SELECT ("user_id", "rejection_mail") ON "user_settings" TO autopilot_forward;
--> statement-breakpoint
GRANT INSERT ON "audit_events" TO autopilot_forward;
--> statement-breakpoint
GRANT SELECT, INSERT ON "outbox" TO autopilot_forward;
--> statement-breakpoint
CREATE POLICY "inbound_messages_user_isolation_forward" ON "inbound_messages" FOR ALL TO autopilot_forward USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "mail_forwards_user_isolation_forward" ON "mail_forwards" FOR ALL TO autopilot_forward USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "mail_destinations_user_isolation_forward" ON "mail_destinations" FOR ALL TO autopilot_forward USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "email_events_select_forward" ON "email_events" FOR SELECT TO autopilot_forward USING ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "users_select_forward" ON "users" FOR SELECT TO autopilot_forward USING ("id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "user_settings_select_forward" ON "user_settings" FOR SELECT TO autopilot_forward USING ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "audit_events_user_insert_forward" ON "audit_events" FOR INSERT TO autopilot_forward WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "audit_events_system_insert_forward" ON "audit_events" FOR INSERT TO autopilot_forward WITH CHECK ("user_id" IS NULL AND app_current_system_scope() = 'mail_forward');
--> statement-breakpoint
CREATE POLICY "outbox_user_select_forward" ON "outbox" FOR SELECT TO autopilot_forward USING ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "outbox_user_insert_forward" ON "outbox" FOR INSERT TO autopilot_forward WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
-- The two functions read across people. Their owner sees the rows only while app.mail_gate is on, which
-- they set for themselves and clear again.
GRANT SELECT ("id", "user_id", "state", "object_key", "form", "forward_after", "created_at", "email_event_id") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "category") ON "email_events" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "mail_forwards" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "email_events_mail_gate" ON "email_events" FOR SELECT TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
CREATE POLICY "mail_forwards_mail_gate" ON "mail_forwards" FOR ALL TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on') WITH CHECK (current_setting('app.mail_gate', true) = 'on');
--> statement-breakpoint
CREATE FUNCTION app_mail_forward_claim(p_limit integer)
  RETURNS TABLE (user_id uuid, message_id uuid, object_key text, form text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_listing = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  RETURN QUERY
  WITH due AS (
    SELECT i."id", i."user_id", i."object_key", i."form",
           (e."category" = 'verification_code') AS sign_in,
           (f."released_at" IS NOT NULL) AS released, i."created_at"
      FROM "inbound_messages" i
      LEFT JOIN "email_events" e ON e."id" = i."email_event_id"
      LEFT JOIN "mail_forwards" f ON f."message_id" = i."id"
     WHERE i."state" = 'waiting' AND i."object_key" IS NOT NULL
       AND (i."forward_after" IS NULL OR i."forward_after" <= now())
       AND (f."message_id" IS NULL OR
            (f."delivered_at" IS NULL AND f."accepted_at" IS NULL
             AND (f."lease_until" IS NULL OR f."lease_until" <= now())
             AND (f."next_try_at" IS NULL OR f."next_try_at" <= now())
             -- A worker that died after handing it to SES leaves a lease that ends without an answer:
             -- wait for SES's `Send` event (10 minutes, 3 for sign-in mail) before sending it again.
             AND (f."tries" = 0 OR f."last_result" IS NOT NULL OR f."next_try_at" IS NOT NULL
                  OR f."lease_until" + (CASE WHEN e."category" = 'verification_code'
                       THEN interval '3 minutes' ELSE interval '10 minutes' END) <= now())))
     ORDER BY sign_in DESC NULLS LAST, released DESC, i."created_at"
     LIMIT least(greatest(p_limit, 1), 100)
  ), taken AS (
    INSERT INTO "mail_forwards" AS f ("message_id", "user_id", "tries", "lease_until")
    SELECT d."id", d."user_id", 1, now() + interval '3 minutes' FROM due d
    ON CONFLICT ("message_id") DO UPDATE
       SET "tries" = f."tries" + 1, "lease_until" = now() + interval '3 minutes'
     -- Two workers that pick the same row meet here: the second finds the lease of the first.
     WHERE f."lease_until" IS NULL OR f."lease_until" <= now()
    RETURNING f."message_id"
  )
  SELECT d."user_id", d."id", d."object_key", d."form"
    FROM due d JOIN taken t ON t."message_id" = d."id";
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_forward_claim(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_forward_claim(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_forward_claim(integer) TO autopilot_forward;
--> statement-breakpoint
CREATE FUNCTION app_mail_forward_owner(p_message uuid)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.mail_gate = ''
  SET app.employer_claims = ''
  SET app.drafted_recovery = ''
  SET app.route_views = ''
  SET app.employer_listing = ''
AS $$
#variable_conflict use_column
DECLARE owner uuid;
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  SELECT i."user_id" INTO owner FROM "inbound_messages" i WHERE i."id" = p_message;
  PERFORM set_config('app.mail_gate', '', true);
  RETURN owner;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_forward_owner(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_forward_owner(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_forward_owner(uuid) TO autopilot_forward;
--> statement-breakpoint
-- It may ask which rows still owe an object, so that a message that came to two addresses keeps its one
-- object until both are done (design section 4, step 6).
GRANT EXECUTE ON FUNCTION app_mail_objects(text[]) TO autopilot_forward;
