-- T-837 part 2e: reminders a week, a day and an hour before an event (docs/design/T-835.md 4.1).
-- The registration keeps which reminders went out, so none goes twice. The finder runs in system
-- scope event_sweep with no user and marks what it returns; packages/core/src/events/reminders.ts
-- holds the same rule (remindersDue) and an int test compares the two.
ALTER TABLE "event_registrations" ADD COLUMN "reminders_sent" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
COMMENT ON COLUMN "event_registrations"."reminders_sent" IS 'class=S1 flags=';--> statement-breakpoint
GRANT UPDATE ("reminders_sent") ON "event_registrations" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "event_registrations_definer_sweep_mark" ON "event_registrations" AS PERMISSIVE FOR UPDATE TO autopilot_migrator
  USING (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep')
  WITH CHECK (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep');--> statement-breakpoint
-- One row per registration with a reminder due. When several are due at once (a late run) only the
-- most imminent goes out, and all of them are marked. A reminder whose time passed before the
-- person registered is skipped, and an event that has started has none. Only registrations with a
-- reminder due are taken before the limit, so a long list of people with nothing due cannot starve the rest.
CREATE FUNCTION event_due_reminders(p_limit integer)
  RETURNS TABLE (user_id uuid, event_id uuid, kind text)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_sign_in = '' SET app.send_health = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.employer_user_id = '' SET app.employer_org_id = ''
AS $$
DECLARE
  v_cap integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'event_sweep' THEN
    RAISE EXCEPTION 'event_due_reminders needs system scope event_sweep and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_cap := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 1000);
  RETURN QUERY
  WITH due AS (
    SELECT r.id AS rid, r.user_id AS uid, r.event_id AS eid, x.kinds
    FROM event_registrations r JOIN events e ON e.id = r.event_id
    CROSS JOIN LATERAL (
      SELECT ARRAY(SELECT k.kind FROM (VALUES ('week', interval '7 days'), ('day', interval '1 day'), ('hour', interval '1 hour')) AS k(kind, before)
        WHERE e.starts_at - k.before > r.created_at AND e.starts_at - k.before <= now()
          AND NOT (k.kind = ANY (r.reminders_sent))
        ORDER BY k.before) AS kinds
    ) x
    WHERE r.state = 'registered' AND e.status IN ('published', 'live') AND NOT e.is_test
      AND e.starts_at > now() AND cardinality(x.kinds) > 0
    ORDER BY r.id LIMIT v_cap
    FOR UPDATE OF r SKIP LOCKED
  ), marked AS (
    UPDATE event_registrations r SET reminders_sent = r.reminders_sent || d.kinds
      FROM due d WHERE r.id = d.rid
      RETURNING r.user_id AS uid, r.event_id AS eid, d.kinds AS kinds
  )
  SELECT m.uid, m.eid, m.kinds[1] FROM marked m;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_due_reminders(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_due_reminders(integer) TO autopilot_worker;
