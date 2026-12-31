-- T-991: the invite page of the support console. Which staff account may use it is deploy
-- configuration, checked by the console; these functions add the staff, key and audit checks every
-- console write has. They reuse the invite gate of the sign-up migration.
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_ck";--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_ck" CHECK ("action" in ('staff.sign_in', 'staff.sign_in_failed', 'staff.create', 'staff.disable', 'staff.enrol.issue', 'staff.key.enroll', 'staff.key.clone_suspected', 'staff.session.revoke_all', 'breakglass.request', 'breakglass.approve', 'breakglass.issue', 'terms.confirm', 'terms.withdraw', 'terms.grant', 'terms.close', 'invite.create', 'invite.cancel'));--> statement-breakpoint
GRANT INSERT ON "invites" TO autopilot_migrator;--> statement-breakpoint
CREATE FUNCTION staff_invite_create(p_actor uuid, p_id uuid, p_code_hash bytea) RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
AS $$
DECLARE
  v_expires timestamptz := now() + interval '14 days';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL
       AND EXISTS (SELECT 1 FROM "staff_security_keys" k
                    WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'an active staff member with a security key is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_code_hash IS NULL OR length(p_code_hash) <> 32 THEN
    RAISE EXCEPTION 'a 32 byte code hash is required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.invite_redeem', 'on', true);
  INSERT INTO "invites" ("id", "code_hash", "staff_id", "expires_at")
  VALUES (p_id, p_code_hash, p_actor, v_expires);
  PERFORM set_config('app.invite_redeem', '', true);
  PERFORM app_staff_audit(p_actor, 'invite.create', 'id=' || p_id::text);
  RETURN v_expires;
END
$$;--> statement-breakpoint
ALTER FUNCTION staff_invite_create(uuid, uuid, bytea) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_invite_create(uuid, uuid, bytea) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_invite_create(uuid, uuid, bytea) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION staff_invite_cancel(p_actor uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL
       AND EXISTS (SELECT 1 FROM "staff_security_keys" k
                    WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'an active staff member with a security key is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.invite_redeem', 'on', true);
  UPDATE "invites" SET "cancelled_at" = now()
   WHERE "id" = p_id AND "used_at" IS NULL AND "cancelled_at" IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.invite_redeem', '', true);
  IF v_count = 0 THEN
    RAISE EXCEPTION 'no unused code with that id' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM app_staff_audit(p_actor, 'invite.cancel', 'id=' || p_id::text);
END
$$;--> statement-breakpoint
ALTER FUNCTION staff_invite_cancel(uuid, uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_invite_cancel(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_invite_cancel(uuid, uuid) TO autopilot_support;--> statement-breakpoint
CREATE FUNCTION staff_invite_list(p_actor uuid) RETURNS TABLE (id uuid, created_at timestamptz, expires_at timestamptz, used_at timestamptz, cancelled_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE
  SET search_path = pg_catalog, public
  SET app.auth_lookup = '' SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.support_user = ''
  SET app.support_scope = '' SET app.support_check = '' SET app.audio_sweep = '' SET app.job_closure = ''
  SET app.llm_budget = '' SET app.enrich_demand = '' SET app.notify_lookup = '' SET app.files_sweep = ''
  SET app.outbox_admin = '' SET app.match_fanout = '' SET app.ops_metrics = '' SET app.email_fingerprint = ''
  SET app.audit_export = '' SET app.account_flags = '' SET app.posting_clear = '' SET app.push_token_claim = ''
  SET app.employer_user_id = '' SET app.employer_org_id = '' SET app.employer_sign_in = '' SET app.send_pilot = ''
  SET app.send_health = '' SET app.crawl_demand = '' SET app.detail_request = '' SET app.invite_redeem = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL
       AND EXISTS (SELECT 1 FROM "staff_security_keys" k
                    WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'an active staff member with a security key is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.invite_redeem', 'on', true);
  RETURN QUERY
    SELECT i."id", i."created_at", i."expires_at", i."used_at", i."cancelled_at"
      FROM "invites" i ORDER BY i."created_at" DESC, i."id" LIMIT 500;
  PERFORM set_config('app.invite_redeem', '', true);
END
$$;--> statement-breakpoint
ALTER FUNCTION staff_invite_list(uuid) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_invite_list(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_invite_list(uuid) TO autopilot_support;
