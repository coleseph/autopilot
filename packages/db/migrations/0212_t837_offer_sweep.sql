-- T-837 part 3c (W2's condition): the sweep of overdue waitlist offers. A person who is offered a
-- slot and does nothing holds it until the offer runs out; without this sweep the next person in
-- the queue hears nothing until someone touches the slot. Scope event_sweep, worker role, no user.
-- The migrator reads and writes only what the sweep needs, and only under that scope.
CREATE POLICY "event_slots_definer_sweep" ON "event_slots" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep')
  WITH CHECK (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep');--> statement-breakpoint
CREATE POLICY "event_waitlist_definer_sweep" ON "event_waitlist" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep')
  WITH CHECK (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep');--> statement-breakpoint
CREATE POLICY "event_registrations_definer_sweep" ON "event_registrations" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (app_current_user_id() IS NULL AND app_current_system_scope() = 'event_sweep');--> statement-breakpoint
-- Returns how many slots it moved on. Each slot is locked like event_offer_next locks it (skipping
-- one somebody else holds), so a person taking an offer at the same moment wins and the sweep
-- leaves that slot for its next run. Offer windows repeat event_offer_next: 12 h, 2 h, 10 minutes.
CREATE FUNCTION event_sweep_offers(p_limit integer)
  RETURNS integer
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
  v_slot RECORD;
  v_ev RECORD;
  v_entry RECORD;
  v_ms bigint;
  v_moved integer := 0;
  v_cap integer;
BEGIN
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'event_sweep' THEN
    RAISE EXCEPTION 'event_sweep_offers needs system scope event_sweep and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_cap := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  FOR v_slot IN
    SELECT s.id, s.event_id FROM event_slots s
      WHERE s.state = 'offered'
        AND NOT EXISTS (SELECT 1 FROM event_waitlist w
          WHERE w.target_id = s.id AND w.state = 'offered' AND w.offer_ends_at > now())
      ORDER BY s.id LIMIT v_cap
      FOR UPDATE OF s SKIP LOCKED
  LOOP
    UPDATE event_waitlist SET state = 'expired', offer_ends_at = NULL
      WHERE target_id = v_slot.id AND state = 'offered' AND offer_ends_at <= now();
    UPDATE event_slots SET state = 'open' WHERE id = v_slot.id;
    v_moved := v_moved + 1;
    SELECT starts_at, time_zone, ends_at INTO v_ev FROM events WHERE id = v_slot.event_id;
    CONTINUE WHEN v_ev.ends_at IS NULL OR v_ev.ends_at <= now();
    LOOP
      SELECT w.id, w.user_id INTO v_entry FROM event_waitlist w
        WHERE w.target_id = v_slot.id AND w.state = 'waiting' ORDER BY w.seq LIMIT 1;
      EXIT WHEN v_entry.id IS NULL;
      IF EXISTS (SELECT 1 FROM event_registrations r WHERE r.event_id = v_slot.event_id
                 AND r.user_id = v_entry.user_id AND r.state = 'registered') THEN
        IF (now() AT TIME ZONE v_ev.time_zone)::date = (v_ev.starts_at AT TIME ZONE v_ev.time_zone)::date THEN
          v_ms := 600000;
        ELSIF v_ev.starts_at - now() > interval '48 hours' THEN
          v_ms := 43200000;
        ELSE
          v_ms := 7200000;
        END IF;
        UPDATE event_waitlist SET state = 'offered', offer_ends_at = now() + (v_ms || ' milliseconds')::interval
          WHERE id = v_entry.id;
        UPDATE event_slots SET state = 'offered' WHERE id = v_slot.id;
        EXIT;
      END IF;
      UPDATE event_waitlist SET state = 'left' WHERE id = v_entry.id;
    END LOOP;
  END LOOP;
  RETURN v_moved;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_sweep_offers(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_sweep_offers(integer) TO autopilot_worker;
