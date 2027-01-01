-- T-1016 part 5b (design section 5): the text version. A message the forwarder cannot send whole (a virus
-- that the person asked about, a check that gave no answer, a form SES refused) is asked for with
-- `mail_forwards.text_wanted_at`. The sorter looks for those, writes a text object, and notes where it lies in
-- `text_key`. It learns ids, the object, the sender's domain and two flags, never an address of the person.
-- Expand only.
GRANT SELECT ("id", "state", "sender_verified", "marked_spam", "form") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("category", "sender_domain", "received_at") ON "email_events" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("message_id", "user_id", "text_key") ON "mail_forwards" TO autopilot_mail;
--> statement-breakpoint
GRANT UPDATE ("text_key") ON "mail_forwards" TO autopilot_mail;
--> statement-breakpoint
CREATE POLICY "mail_forwards_select_mail" ON "mail_forwards" FOR SELECT TO autopilot_mail USING ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE POLICY "mail_forwards_update_mail" ON "mail_forwards" FOR UPDATE TO autopilot_mail USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());
--> statement-breakpoint
CREATE FUNCTION app_mail_text_due(p_limit integer)
  RETURNS TABLE (message_id uuid, user_id uuid, object_key text, sender_domain text, sender_verified boolean,
                 marked_spam boolean, form text, released_from text, last_result text, received_at timestamptz)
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
    SELECT i."id", i."user_id", i."object_key", e."sender_domain", i."sender_verified", i."marked_spam", i."form",
           f."released_from", f."last_result", e."received_at"
      FROM "mail_forwards" f
      JOIN "inbound_messages" i ON i."id" = f."message_id"
      JOIN "email_events" e ON e."id" = i."email_event_id"
     WHERE f."text_wanted_at" IS NOT NULL AND f."text_key" IS NULL AND f."delivered_at" IS NULL
       AND i."object_key" IS NOT NULL AND i."state" IN ('waiting', 'held')
     ORDER BY f."text_wanted_at" LIMIT least(greatest(p_limit, 1), 100);
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_text_due(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_text_due(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_text_due(integer) TO autopilot_mail;
--> statement-breakpoint
-- T-1016 part 5d (design section 7, loops): a mark counts only when its row exists, belongs to the same
-- person, and was really sent on in the last 30 days. The sorter asks; it learns yes or no.
CREATE FUNCTION app_mail_forward_seen(p_message uuid, p_user uuid, p_days integer)
  RETURNS boolean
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
DECLARE seen boolean;
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM "mail_forwards" f
     WHERE f."message_id" = p_message AND f."user_id" = p_user
       AND coalesce(f."delivered_at", f."accepted_at") > now() - make_interval(days => least(greatest(p_days, 1), 30))
  ) INTO seen;
  PERFORM set_config('app.mail_gate', '', true);
  RETURN seen;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_forward_seen(uuid, uuid, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_forward_seen(uuid, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_forward_seen(uuid, uuid, integer) TO autopilot_mail;
