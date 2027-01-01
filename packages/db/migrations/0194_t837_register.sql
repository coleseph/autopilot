-- T-837 part 2b (docs/design/T-835.md 4.1): registering for an open event and cancelling, as two
-- candidate definer functions. The app role still holds SELECT only on event_registrations and
-- event_bookings: these two are the writers. Invitation and school-email events come with part 3.
-- events.updated_at is read for the calendar file's SEQUENCE.
GRANT SELECT ("updated_at") ON "events" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ("id", "status", "access", "is_test", "ends_at", "capacity") ON "events" TO autopilot_migrator;--> statement-breakpoint
-- The migrator reads a registrable event and locks its row (FOR UPDATE needs the policy below to
-- pass) for the caller only; WITH CHECK (false) means it can never write through this policy.
CREATE POLICY "events_definer_register" ON "events" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_user_id() IS NOT NULL AND status IN ('published', 'live') AND NOT is_test)
  WITH CHECK (false);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ("state") ON "event_registrations" TO autopilot_migrator;--> statement-breakpoint
GRANT UPDATE ("state") ON "event_bookings" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "user_id", "event_id", "state", "starts_at") ON "event_bookings" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "event_registrations_definer_own" ON "event_registrations" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint
-- The capacity count reads every registration of the event, but only for a caller with a user and
-- only for an event the first policy lets the migrator read.
CREATE POLICY "event_registrations_definer_count" ON "event_registrations" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (app_current_user_id() IS NOT NULL AND event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
CREATE POLICY "event_bookings_definer_own" ON "event_bookings" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint
CREATE FUNCTION event_register(p_event uuid)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.system_scope = '' SET app.staff_id = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_ev RECORD;
  v_reg RECORD;
  v_id uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to register' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The row lock serialises the capacity count, so two people never take the last place.
  SELECT id, access, ends_at, capacity INTO v_ev FROM events
    WHERE id = p_event AND status IN ('published', 'live') AND NOT is_test FOR UPDATE;
  IF v_ev.id IS NULL THEN
    RAISE EXCEPTION 'no such event' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_ev.access <> 'open' THEN
    RAISE EXCEPTION 'needs_access' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_ev.ends_at <= now() THEN
    RAISE EXCEPTION 'event_over' USING ERRCODE = 'check_violation';
  END IF;
  SELECT id, state INTO v_reg FROM event_registrations WHERE event_id = p_event AND user_id = v_user;
  IF v_reg.state = 'registered' THEN
    RETURN v_reg.id;
  END IF;
  IF (SELECT count(*) FROM event_registrations WHERE event_id = p_event AND state = 'registered') >= v_ev.capacity THEN
    RAISE EXCEPTION 'event_full' USING ERRCODE = 'check_violation';
  END IF;
  IF v_reg.id IS NOT NULL THEN
    UPDATE event_registrations SET state = 'registered' WHERE id = v_reg.id;
    RETURN v_reg.id;
  END IF;
  INSERT INTO event_registrations (event_id, user_id, state, code_ref)
    VALUES (p_event, v_user, 'registered', substr(replace(gen_random_uuid()::text, '-', ''), 1, 20))
    RETURNING id INTO v_id;
  RETURN v_id;
END $$;--> statement-breakpoint
CREATE FUNCTION event_cancel_registration(p_event uuid)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = '' SET app.posting_clear = ''
  SET app.push_token_claim = '' SET app.send_pilot = '' SET app.drafted_recovery = '' SET app.employer_claims = ''
  SET app.employer_sign_in = '' SET app.send_health = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.system_scope = '' SET app.staff_id = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_n integer;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to cancel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One transaction: the registration and every booking of this person at this event end together.
  UPDATE event_registrations SET state = 'cancelled'
    WHERE event_id = p_event AND user_id = v_user AND state <> 'cancelled';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE event_bookings SET state = 'cancelled'
    WHERE event_id = p_event AND user_id = v_user AND state = 'booked';
  RETURN v_n > 0;
END $$;--> statement-breakpoint
ALTER FUNCTION event_register(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
ALTER FUNCTION event_cancel_registration(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_register(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_cancel_registration(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_register(uuid) TO autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_cancel_registration(uuid) TO autopilot_app;
