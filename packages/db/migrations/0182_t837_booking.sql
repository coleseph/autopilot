-- T-837 part 3b (docs/design/T-835.md 4.2 and 8): booking a slot with rounds and caps, and the
-- waitlist. Writers are audited candidate definers; the app role keeps SELECT only on the tables.
-- event_waitlist has no foreign key to events or slots (the T-965 wall). Rounds and caps repeat
-- packages/core/src/events/rounds.ts in SQL; an int test compares the two.
CREATE TABLE "event_waitlist" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"event_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "event_waitlist_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1) NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"offer_ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_waitlist_target_ck" CHECK ("event_waitlist"."target_kind" in ('event', 'slot', 'mentor_slot', 'seat')),
	CONSTRAINT "event_waitlist_state_ck" CHECK ("event_waitlist"."state" in ('waiting', 'offered', 'taken', 'passed', 'left', 'expired')),
	CONSTRAINT "event_waitlist_offer_ck" CHECK (("event_waitlist"."state" = 'offered') = ("event_waitlist"."offer_ends_at" is not null))
);--> statement-breakpoint
ALTER TABLE "event_waitlist" ADD CONSTRAINT "event_waitlist_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_waitlist_live_key" ON "event_waitlist" USING btree ("user_id","target_id") WHERE state in ('waiting', 'offered');--> statement-breakpoint
CREATE INDEX "event_waitlist_queue_idx" ON "event_waitlist" USING btree ("target_id","seq") WHERE state = 'waiting';--> statement-breakpoint
CREATE INDEX "event_waitlist_event_idx" ON "event_waitlist" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "event_waitlist_user_idx" ON "event_waitlist" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "event_waitlist_set_updated_at" BEFORE UPDATE ON "event_waitlist" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "event_waitlist" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_waitlist" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON "event_waitlist" TO autopilot_app;--> statement-breakpoint
CREATE POLICY "event_waitlist_own" ON "event_waitlist" AS PERMISSIVE FOR ALL TO autopilot_app, autopilot_worker
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint
CREATE POLICY "event_waitlist_retention_select" ON "event_waitlist" FOR SELECT TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "events" p WHERE p."id" = "event_waitlist"."event_id" AND p."ends_at" < now() - interval '90 days')));--> statement-breakpoint
CREATE POLICY "event_waitlist_retention_delete" ON "event_waitlist" FOR DELETE TO autopilot_worker USING (app_current_system_scope() = 'retention_purge' AND (EXISTS (SELECT 1 FROM "events" p WHERE p."id" = "event_waitlist"."event_id" AND p."ends_at" < now() - interval '90 days')));--> statement-breakpoint
GRANT SELECT, DELETE ON "event_waitlist" TO autopilot_worker;--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."event_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."target_kind" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."target_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."seq" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."state" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."offer_ends_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "event_waitlist"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
-- The definers read the host side for the caller only, as in event_register: round times and the
-- slot grid of a bookable event, the slots, and the booth's organisation.
GRANT SELECT ("starts_at", "time_zone", "booking_opens_at", "round2_opens_at", "open_to_all_at") ON "events" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "event_id", "org_id") ON "event_booths" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "event_id", "booth_id", "starts_at", "state"), UPDATE ("state") ON "event_slots" TO autopilot_migrator;--> statement-breakpoint
GRANT INSERT ON "event_bookings" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("slot_id") ON "event_bookings" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "event_waitlist" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "event_booths_definer_read" ON "event_booths" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (app_current_user_id() IS NOT NULL AND event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
CREATE POLICY "event_slots_definer" ON "event_slots" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_user_id() IS NOT NULL AND event_id IN (SELECT e.id FROM events e))
  WITH CHECK (app_current_user_id() IS NOT NULL AND event_id IN (SELECT e.id FROM events e));--> statement-breakpoint
CREATE POLICY "event_waitlist_definer_own" ON "event_waitlist" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint
-- The queue of a slot the caller can see: read to pick the next person, and written only to offer.
CREATE POLICY "event_waitlist_definer_queue" ON "event_waitlist" AS PERMISSIVE FOR ALL TO autopilot_migrator
  USING (app_current_user_id() IS NOT NULL AND target_id IN (SELECT s.id FROM event_slots s))
  WITH CHECK (app_current_user_id() IS NOT NULL AND target_id IN (SELECT s.id FROM event_slots s));--> statement-breakpoint
CREATE FUNCTION event_offer_next(p_slot uuid)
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
  v_slot RECORD;
  v_ev RECORD;
  v_entry RECORD;
  v_ms bigint;
BEGIN
  -- The slot row lock serialises offers: live offers never exceed free places (one, here).
  SELECT id, event_id, state INTO v_slot FROM event_slots WHERE id = p_slot FOR UPDATE;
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
      IF (now() AT TIME ZONE v_ev.time_zone)::date = (v_ev.starts_at AT TIME ZONE v_ev.time_zone)::date THEN
        v_ms := 600000;
      ELSIF v_ev.starts_at - now() > interval '48 hours' THEN
        v_ms := 43200000;
      ELSE
        v_ms := 7200000;
      END IF;
      UPDATE event_waitlist SET state = 'offered', offer_ends_at = now() + (v_ms || ' milliseconds')::interval
        WHERE id = v_entry.id;
      UPDATE event_slots SET state = 'offered' WHERE id = p_slot;
      RETURN v_entry.id;
    END IF;
    UPDATE event_waitlist SET state = 'left' WHERE id = v_entry.id;
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION event_book_core(p_user uuid, p_slot uuid, p_offer uuid)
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
  v_slot RECORD;
  v_ev RECORD;
  v_org uuid;
  v_round text;
  v_total int;
  v_with int;
  v_cap int;
  v_id uuid;
  v_t timestamptz := now();
BEGIN
  SELECT id, event_id, booth_id, starts_at, state INTO v_slot FROM event_slots WHERE id = p_slot FOR UPDATE;
  IF v_slot.id IS NULL OR v_slot.booth_id IS NULL THEN
    RAISE EXCEPTION 'no_such_slot' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT id, ends_at, starts_at, booking_opens_at, round2_opens_at, open_to_all_at INTO v_ev FROM events
    WHERE id = v_slot.event_id AND status IN ('published', 'live') AND NOT is_test;
  IF v_ev.id IS NULL THEN
    RAISE EXCEPTION 'no_such_slot' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM event_registrations r WHERE r.event_id = v_ev.id
                 AND r.user_id = p_user AND r.state = 'registered') THEN
    RAISE EXCEPTION 'not_registered' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- A slot with a live offer is bookable only by the person it was offered to.
  IF v_slot.state <> 'open' AND NOT (v_slot.state = 'offered' AND p_offer IS NOT NULL) THEN
    RAISE EXCEPTION 'slot_taken' USING ERRCODE = 'check_violation';
  END IF;
  IF v_t >= v_ev.ends_at THEN v_round := 'closed';
  ELSIF v_t >= COALESCE(v_ev.open_to_all_at, v_ev.starts_at - interval '48 hours') THEN v_round := 'open_to_all';
  ELSIF v_ev.round2_opens_at IS NOT NULL AND v_t >= v_ev.round2_opens_at THEN v_round := 'round2';
  ELSIF v_ev.booking_opens_at IS NULL OR v_t >= v_ev.booking_opens_at THEN v_round := 'round1';
  ELSE v_round := 'not_open';
  END IF;
  IF v_round IN ('not_open', 'closed') THEN
    RAISE EXCEPTION '%', v_round USING ERRCODE = 'check_violation';
  END IF;
  SELECT org_id INTO v_org FROM event_booths WHERE id = v_slot.booth_id;
  SELECT count(*), count(*) FILTER (WHERE bo.org_id = v_org) INTO v_total, v_with
    FROM event_bookings b
    JOIN event_slots s ON s.id = b.slot_id
    LEFT JOIN event_booths bo ON bo.id = s.booth_id
    WHERE b.user_id = p_user AND b.event_id = v_ev.id AND b.state = 'booked';
  v_cap := CASE v_round WHEN 'round1' THEN 3 ELSE 6 END;
  IF v_total + 1 > v_cap THEN
    RAISE EXCEPTION 'person_cap' USING ERRCODE = 'check_violation';
  END IF;
  IF v_round <> 'round1' AND v_with + 1 > 2 THEN
    RAISE EXCEPTION 'employer_cap' USING ERRCODE = 'check_violation';
  END IF;
  BEGIN
    INSERT INTO event_bookings (event_id, slot_id, user_id, starts_at, state)
      VALUES (v_ev.id, p_slot, p_user, v_slot.starts_at, 'booked') RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'overlap' USING ERRCODE = 'check_violation';
  END;
  UPDATE event_slots SET state = 'booked' WHERE id = p_slot;
  RETURN v_id;
END $$;--> statement-breakpoint
CREATE FUNCTION event_book(p_slot uuid)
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
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to book' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN event_book_core(v_user, p_slot, NULL);
END $$;--> statement-breakpoint
CREATE FUNCTION event_cancel_booking(p_booking uuid)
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
  v_b RECORD;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to cancel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, slot_id INTO v_b FROM event_bookings WHERE id = p_booking AND user_id = v_user AND state = 'booked';
  IF v_b.id IS NULL THEN RETURN false; END IF;
  UPDATE event_bookings SET state = 'cancelled' WHERE id = v_b.id;
  UPDATE event_slots SET state = 'open' WHERE id = v_b.slot_id AND state = 'booked';
  PERFORM event_offer_next(v_b.slot_id);
  RETURN true;
END $$;--> statement-breakpoint
CREATE FUNCTION event_waitlist_join(p_slot uuid)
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
  v_slot RECORD;
  v_id uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to wait' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, event_id, state INTO v_slot FROM event_slots WHERE id = p_slot;
  IF v_slot.id IS NULL THEN
    RAISE EXCEPTION 'no_such_slot' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM event_registrations r WHERE r.event_id = v_slot.event_id
                 AND r.user_id = v_user AND r.state = 'registered') THEN
    RAISE EXCEPTION 'not_registered' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_slot.state = 'open' THEN
    RAISE EXCEPTION 'slot_open' USING ERRCODE = 'check_violation';
  END IF;
  SELECT id INTO v_id FROM event_waitlist WHERE user_id = v_user AND target_id = p_slot AND state IN ('waiting', 'offered');
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO event_waitlist (event_id, target_kind, target_id, user_id)
    VALUES (v_slot.event_id, 'slot', p_slot, v_user) RETURNING id INTO v_id;
  RETURN v_id;
END $$;--> statement-breakpoint
CREATE FUNCTION event_waitlist_leave(p_entry uuid)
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
  v_e RECORD;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to leave' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, target_id, state INTO v_e FROM event_waitlist WHERE id = p_entry AND user_id = v_user AND state IN ('waiting', 'offered');
  IF v_e.id IS NULL THEN RETURN false; END IF;
  UPDATE event_waitlist SET state = CASE v_e.state WHEN 'offered' THEN 'passed' ELSE 'left' END, offer_ends_at = NULL WHERE id = v_e.id;
  IF v_e.state = 'offered' THEN
    UPDATE event_slots SET state = 'open' WHERE id = v_e.target_id AND state = 'offered';
    PERFORM event_offer_next(v_e.target_id);
  END IF;
  RETURN true;
END $$;--> statement-breakpoint
CREATE FUNCTION event_waitlist_take(p_entry uuid)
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
  v_e RECORD;
  v_id uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to book' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, target_id, state, offer_ends_at INTO v_e FROM event_waitlist WHERE id = p_entry AND user_id = v_user;
  IF v_e.id IS NULL OR v_e.state <> 'offered' THEN
    RAISE EXCEPTION 'no_offer' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_e.offer_ends_at <= now() THEN
    UPDATE event_waitlist SET state = 'expired', offer_ends_at = NULL WHERE id = v_e.id;
    UPDATE event_slots SET state = 'open' WHERE id = v_e.target_id AND state = 'offered';
    PERFORM event_offer_next(v_e.target_id);
    -- Not an exception: that would undo the expiry and the next offer. NULL means it ran out.
    RETURN NULL;
  END IF;
  v_id := event_book_core(v_user, v_e.target_id, v_e.id);
  UPDATE event_waitlist SET state = 'taken', offer_ends_at = NULL WHERE id = v_e.id;
  RETURN v_id;
END $$;--> statement-breakpoint
ALTER FUNCTION event_offer_next(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_offer_next(uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION event_book_core(uuid, uuid, uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_book_core(uuid, uuid, uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION event_book(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_book(uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION event_cancel_booking(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_cancel_booking(uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION event_waitlist_join(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_waitlist_join(uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION event_waitlist_leave(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_waitlist_leave(uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION event_waitlist_take(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_waitlist_take(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_book(uuid) TO autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_cancel_booking(uuid) TO autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_waitlist_join(uuid) TO autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_waitlist_leave(uuid) TO autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_waitlist_take(uuid) TO autopilot_app;
--> statement-breakpoint
-- What a registered person sees of an event's slots: the employer's name, the time, and only what
-- it means for them (free, theirs, offered to them, waiting, or full). No one else's name or state.
GRANT SELECT ("id", "name") ON "employer_orgs" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "employer_orgs_definer_event_name" ON "employer_orgs" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (app_current_user_id() IS NOT NULL AND id IN (SELECT b.org_id FROM event_booths b));--> statement-breakpoint
CREATE FUNCTION event_slots_view(p_event uuid)
  RETURNS TABLE (slot_id uuid, starts_at timestamptz, employer text, status text, booking_id uuid, entry_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to see slots' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM event_registrations r WHERE r.event_id = p_event
                 AND r.user_id = v_user AND r.state = 'registered') THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, s.starts_at, o.name,
           CASE WHEN b.id IS NOT NULL THEN 'mine'
                WHEN w.state = 'offered' THEN 'my_offer'
                WHEN w.state = 'waiting' THEN 'waiting'
                WHEN s.state = 'open' THEN 'open'
                ELSE 'full' END,
           b.id, w.id
      FROM event_slots s
      JOIN event_booths bo ON bo.id = s.booth_id
      JOIN employer_orgs o ON o.id = bo.org_id
      LEFT JOIN event_bookings b ON b.slot_id = s.id AND b.user_id = v_user AND b.state = 'booked'
      LEFT JOIN event_waitlist w ON w.target_id = s.id AND w.user_id = v_user AND w.state IN ('waiting', 'offered')
     WHERE s.event_id = p_event AND s.state <> 'closed' AND s.state <> 'failed'
     ORDER BY s.starts_at, o.name;
END $$;--> statement-breakpoint
ALTER FUNCTION event_slots_view(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION event_slots_view(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_slots_view(uuid) TO autopilot_app;--> statement-breakpoint
-- Cancelling a registration must also free what the person held (W2): each booked slot goes back to
-- open, their own queue entries end, a place they were offered is passed on, and every freed slot is
-- offered to the next person. Slots are locked in id order, so two cancels never wait on each other in
-- a circle. Replaces the part 2 function of the same name (its pins are repeated, as CREATE OR
-- REPLACE resets them).
CREATE OR REPLACE FUNCTION event_cancel_registration(p_event uuid)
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
  v_slot uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'sign in to cancel' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE event_registrations SET state = 'cancelled'
    WHERE event_id = p_event AND user_id = v_user AND state <> 'cancelled';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Every slot this person holds or was offered, locked in id order.
  PERFORM 1 FROM event_slots s
    WHERE s.id IN (SELECT b.slot_id FROM event_bookings b
                    WHERE b.event_id = p_event AND b.user_id = v_user AND b.state = 'booked')
       OR s.id IN (SELECT w.target_id FROM event_waitlist w
                    WHERE w.event_id = p_event AND w.user_id = v_user AND w.state = 'offered')
    ORDER BY s.id FOR UPDATE;
  UPDATE event_bookings SET state = 'cancelled'
    WHERE event_id = p_event AND user_id = v_user AND state = 'booked';
  UPDATE event_slots SET state = 'open'
    WHERE state = 'booked' AND event_id = p_event
      AND id IN (SELECT b.slot_id FROM event_bookings b WHERE b.event_id = p_event AND b.user_id = v_user AND b.state = 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM event_bookings o WHERE o.slot_id = event_slots.id AND o.state = 'booked');
  UPDATE event_slots SET state = 'open'
    WHERE state = 'offered' AND event_id = p_event
      AND id IN (SELECT w.target_id FROM event_waitlist w WHERE w.event_id = p_event AND w.user_id = v_user AND w.state = 'offered');
  UPDATE event_waitlist SET state = CASE state WHEN 'offered' THEN 'passed' ELSE 'left' END, offer_ends_at = NULL
    WHERE event_id = p_event AND user_id = v_user AND state IN ('waiting', 'offered');
  FOR v_slot IN
    SELECT s.id FROM event_slots s
      WHERE s.event_id = p_event AND s.state = 'open'
        AND EXISTS (SELECT 1 FROM event_waitlist w WHERE w.target_id = s.id AND w.state = 'waiting')
      ORDER BY s.id
  LOOP
    PERFORM event_offer_next(v_slot);
  END LOOP;
  RETURN v_n > 0;
END $$;
