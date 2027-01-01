-- T-1016 part 6c (design section 9): how long the oldest message that is due has waited to be forwarded, in
-- seconds (0 when none). The forwarder reports it every minute, so that silence pages too. Ids and times only.
-- Expand only.
CREATE FUNCTION app_mail_forward_oldest()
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
DECLARE age integer;
BEGIN
  PERFORM set_config('app.mail_gate', 'on', true);
  SELECT coalesce(max(extract(epoch FROM now() - coalesce(i."forward_after", i."created_at")))::integer, 0) INTO age
    FROM "inbound_messages" i LEFT JOIN "mail_forwards" f ON f."message_id" = i."id"
   WHERE i."state" = 'waiting' AND i."object_key" IS NOT NULL
     AND coalesce(i."forward_after", i."created_at") <= now()
     AND (f."message_id" IS NULL OR (f."delivered_at" IS NULL AND f."accepted_at" IS NULL
          AND (f."next_try_at" IS NULL OR f."next_try_at" <= now())));
  PERFORM set_config('app.mail_gate', '', true);
  RETURN age;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_forward_oldest() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_forward_oldest() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_forward_oldest() TO autopilot_forward;
