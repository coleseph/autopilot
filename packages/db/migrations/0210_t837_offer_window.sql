-- T-837: a waitlist offer never runs past the start of its slot (O7's finding). It is measured from
-- the slot's own start, is 10 minutes on the slot's calendar day in the event's zone or when the
-- start is under 4 hours away, and a slot that has started is offered to no one. Expand-only:
-- CREATE OR REPLACE of one definer, so every gate is pinned again.
CREATE OR REPLACE FUNCTION event_offer_next(p_slot uuid)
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
  SET app.employer_sign_in = '' SET app.send_health = '' SET app.employer_listing = '' SET app.mail_gate = ''
  SET app.crawl_demand = '' SET app.detail_request = '' SET app.job_archive = '' SET app.invite_redeem = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.system_scope = '' SET app.staff_id = ''
AS $$
DECLARE
  v_slot RECORD;
  v_ev RECORD;
  v_entry RECORD;
  v_away interval;
  v_window interval;
  v_near boolean;
BEGIN
  -- The slot row lock serialises offers: live offers never exceed free places (one, here).
  SELECT id, event_id, state, starts_at INTO v_slot FROM event_slots WHERE id = p_slot FOR UPDATE;
  IF v_slot.id IS NULL THEN RETURN NULL; END IF;
  -- An overdue offer is over: its person is expired and the place is free again.
  UPDATE event_waitlist SET state = 'expired', offer_ends_at = NULL
    WHERE target_id = p_slot AND state = 'offered' AND offer_ends_at <= now();
  IF v_slot.state = 'offered' AND NOT EXISTS (
    SELECT 1 FROM event_waitlist WHERE target_id = p_slot AND state = 'offered') THEN
    UPDATE event_slots SET state = 'open' WHERE id = p_slot;
    v_slot.state := 'open';
  END IF;
  IF v_slot.state <> 'open' THEN RETURN NULL; END IF;
  SELECT starts_at, time_zone, ends_at INTO v_ev FROM events WHERE id = v_slot.event_id;
  IF v_ev.ends_at <= now() THEN RETURN NULL; END IF;
  LOOP
    SELECT w.id, w.user_id INTO v_entry FROM event_waitlist w
      WHERE w.target_id = p_slot AND w.state = 'waiting' ORDER BY w.seq LIMIT 1;
    EXIT WHEN v_entry.id IS NULL;
    -- Someone who cancelled their registration since is passed over.
    IF EXISTS (SELECT 1 FROM event_registrations r WHERE r.event_id = v_slot.event_id
               AND r.user_id = v_entry.user_id AND r.state = 'registered') THEN
      -- Measured from the slot's own start: 10 minutes on its calendar day (in the event's zone) or
      -- when it is under 4 hours away, else 12 hours (over 48 hours away) or 2 hours. No offer runs
      -- past the start of the slot, and a slot that has started is offered to no one.
      v_away := v_slot.starts_at - now();
      IF v_away <= interval '0' THEN RETURN NULL; END IF;
      v_near := (now() AT TIME ZONE v_ev.time_zone)::date = (v_slot.starts_at AT TIME ZONE v_ev.time_zone)::date
                OR v_away < interval '4 hours';
      IF v_near THEN
        v_window := interval '10 minutes';
      ELSIF v_away > interval '48 hours' THEN
        v_window := interval '12 hours';
      ELSE
        v_window := interval '2 hours';
      END IF;
      UPDATE event_waitlist SET state = 'offered', offer_ends_at = now() + LEAST(v_window, v_away)
        WHERE id = v_entry.id;
      UPDATE event_slots SET state = 'offered' WHERE id = p_slot;
      RETURN v_entry.id;
    END IF;
    UPDATE event_waitlist SET state = 'left' WHERE id = v_entry.id;
  END LOOP;
  RETURN NULL;
END $$;
