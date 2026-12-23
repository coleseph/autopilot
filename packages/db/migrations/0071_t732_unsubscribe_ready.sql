-- T-732 §6: "unsubscribe from all" also turns off email for the new ready_on_computer reminder
-- (default email off, push on). Same signature, owner and grants as 0067 (CREATE OR REPLACE keeps
-- them); only the kind list changes, and the SET list pins every definer gate on main, including
-- app.match_fanout (0068). Behaviour for the existing kinds is unchanged.
CREATE OR REPLACE FUNCTION notify_unsubscribe(p_token_hash bytea, p_kind text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = ''
AS $$
DECLARE
  v_user uuid;
  v_all text[] := ARRAY['needs_you', 'interview', 'status_change', 'digest', 'ready_on_computer'];
  v_kinds text[];
  v_prefs jsonb;
  v_map jsonb;
  v_k text;
  v_entry jsonb;
BEGIN
  -- Only the API's public redeem may call this, in its subjectless system transaction. The worker
  -- role holds EXECUTE for every worker loop, so the scope names the intended caller (T-717 review).
  IF app_current_user_id() IS NOT NULL OR app_current_system_scope() IS DISTINCT FROM 'notification_unsubscribe' THEN
    RAISE EXCEPTION 'unsubscribe needs system scope notification_unsubscribe and no user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN true;
  END IF;
  PERFORM set_config('app.notify_lookup', 'on', true);
  SELECT t."user_id" INTO v_user FROM "notification_unsubscribe_tokens" t WHERE t."token_hash" = p_token_hash;
  IF v_user IS NOT NULL THEN
    v_kinds := CASE WHEN p_kind = ANY (v_all) THEN ARRAY[p_kind] ELSE v_all END;
    SELECT s."notification_prefs" INTO v_prefs FROM "user_settings" s WHERE s."user_id" = v_user;
    IF v_prefs IS NULL OR jsonb_typeof(v_prefs) <> 'object' THEN v_prefs := '{}'::jsonb; END IF;
    v_map := v_prefs -> 'kinds';
    IF v_map IS NULL OR jsonb_typeof(v_map) <> 'object' THEN v_map := '{}'::jsonb; END IF;
    FOREACH v_k IN ARRAY v_kinds LOOP
      v_entry := v_map -> v_k;
      IF v_entry IS NULL OR jsonb_typeof(v_entry) <> 'object' THEN v_entry := '{}'::jsonb; END IF;
      v_map := jsonb_set(v_map, ARRAY[v_k], v_entry || '{"email": false}'::jsonb, true);
    END LOOP;
    v_prefs := jsonb_set(v_prefs, '{kinds}', v_map, true);
    INSERT INTO "user_settings" ("user_id", "notification_prefs") VALUES (v_user, v_prefs)
      ON CONFLICT ("user_id") DO UPDATE SET "notification_prefs" = EXCLUDED."notification_prefs";
    INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
      VALUES (v_user, 'link', 'notify.unsubscribed', 'notification_prefs',
              CASE WHEN array_length(v_kinds, 1) = 1 THEN v_kinds[1] ELSE 'all' END, NULL, NULL);
  END IF;
  PERFORM set_config('app.notify_lookup', '', true);
  RETURN true;
END $$;
