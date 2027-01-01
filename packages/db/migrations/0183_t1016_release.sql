-- T-1016 part 4 (docs/design/T-1016.md section 6): "send it to me". The person asks for held messages
-- to be sent on; the API calls this function as that person, and nothing else may write `released_at`.
-- Expand only. It moves a held message to `waiting`, notes why it was held, asks for a text version
-- when the reason was a virus or a message nobody read, and stops at 200 a day for each person.
GRANT SELECT ("held_reason") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
GRANT UPDATE ("state", "held_reason", "forward_after") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "inbound_messages_release_gate" ON "inbound_messages" FOR UPDATE TO autopilot_migrator
  USING (current_setting('app.mail_gate', true) = 'on' AND "user_id" = app_current_user_id())
  WITH CHECK (current_setting('app.mail_gate', true) = 'on' AND "user_id" = app_current_user_id());
--> statement-breakpoint
CREATE FUNCTION app_mail_release(p_ids uuid[])
  RETURNS integer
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
DECLARE
  uid uuid := app_current_user_id();
  n integer;
  used integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'no person' USING ERRCODE = '42501'; END IF;
  PERFORM set_config('app.mail_gate', 'on', true);
  SELECT count(*) INTO used FROM "mail_forwards"
   WHERE "user_id" = uid AND "released_at" > now() - interval '1 day';
  IF used + coalesce(cardinality(p_ids), 0) > 200 THEN
    PERFORM set_config('app.mail_gate', '', true);
    RAISE EXCEPTION 'release_limit' USING ERRCODE = 'P0001';
  END IF;
  WITH was AS (
    SELECT i."id", i."held_reason" AS why FROM "inbound_messages" i
     WHERE i."id" = ANY(p_ids) AND i."user_id" = uid AND i."state" = 'held'
       AND i."held_reason" IN ('rejection', 'spam', 'virus', 'one_sender', 'too_many', 'refused', 'unhandled')
       AND i."object_key" IS NOT NULL
  ), moved AS (
    UPDATE "inbound_messages" i SET "state" = 'waiting', "held_reason" = NULL, "forward_after" = NULL
      FROM was WHERE i."id" = was."id"
    RETURNING i."id", was.why
  ), noted AS (
    INSERT INTO "mail_forwards" AS f ("message_id", "user_id", "released_at", "released_from", "text_wanted_at")
    SELECT m."id", uid, now(), m.why, CASE WHEN m.why IN ('virus', 'unhandled') THEN now() END FROM moved m
    ON CONFLICT ("message_id") DO UPDATE
       SET "released_at" = now(), "released_from" = excluded."released_from",
           "text_wanted_at" = coalesce(f."text_wanted_at", excluded."text_wanted_at"),
           "accepted_at" = NULL, "lease_until" = NULL, "next_try_at" = NULL
    RETURNING f."message_id"
  )
  SELECT count(*) INTO n FROM noted;
  PERFORM set_config('app.mail_gate', '', true);
  RETURN n;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_release(uuid[]) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_release(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_release(uuid[]) TO autopilot_app;
