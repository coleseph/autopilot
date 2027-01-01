-- T-1016 part 6b (design section 6): the notice that mail is held. `told_by` says how the person was told
-- ('email' when SES took the notice, 'app' when the mailbox is on our suppression list and the app shows it).
-- The worker may write the two columns of its own people and nothing more. The definer lists which people
-- have held mail nobody told them of (ids only, and whether more than rejections are among it).
-- Expand only.
ALTER TABLE "inbound_messages" ADD COLUMN "told_by" text;
--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_told_by_ck" CHECK ("told_by" is null or ("told_by" in ('email', 'app') and "told_at" is not null));
--> statement-breakpoint
COMMENT ON COLUMN "inbound_messages"."told_by" IS 'class=S1 flags=';
--> statement-breakpoint
GRANT UPDATE ("told_at", "told_by") ON "inbound_messages" TO autopilot_worker;
--> statement-breakpoint
GRANT SELECT ("mail_address_id", "user_id", "state", "held_reason", "told_at", "created_at") ON "inbound_messages" TO autopilot_migrator;
--> statement-breakpoint
CREATE FUNCTION app_mail_held_untold(p_limit integer)
  RETURNS TABLE (user_id uuid, more_than_rejections boolean)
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
  SELECT i."user_id", bool_or(i."held_reason" <> 'rejection')
    FROM "inbound_messages" i
   WHERE i."state" = 'held' AND i."told_at" IS NULL
   GROUP BY i."user_id"
   ORDER BY min(i."created_at")
   LIMIT least(greatest(p_limit, 1), 500);
  PERFORM set_config('app.mail_gate', '', true);
END $$;
--> statement-breakpoint
ALTER FUNCTION app_mail_held_untold(integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mail_held_untold(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_mail_held_untold(integer) TO autopilot_worker;
