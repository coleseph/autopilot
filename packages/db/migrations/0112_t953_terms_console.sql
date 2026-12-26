-- T-953 part 2c (docs/design/T-953.md D4): what the admin /terms view needs. Expand only.
-- - terms.close joins the staff audit actions (closing an operator task is audited).
-- - staff_terms_tasks(actor): the open watcher tasks and the 20 newest closed ones, with the old and new
--   page text of a changed page so the console can show the difference. A confirmer or an admin only.
-- - staff_terms_close_task(actor, id, note): closes one open task with a written note; needs a confirmer or
--   an admin who holds a security key. It moves no register entry and no confirmation: a changed page
--   raises a task and nothing else (T-953 AC 4).
-- - staff_terms_effective(actor): the confirmations that count right now (the same rows SubmitGate reads).
-- All take the actor from the console's staff session; a function that cannot tell is a refusal.
ALTER TABLE "staff_audit_events" DROP CONSTRAINT "staff_audit_events_action_ck"
--> statement-breakpoint
ALTER TABLE "staff_audit_events" ADD CONSTRAINT "staff_audit_events_action_ck" CHECK ("action" in ('staff.sign_in', 'staff.sign_in_failed', 'staff.create', 'staff.disable', 'staff.enrol.issue', 'staff.key.enroll', 'staff.key.clone_suspected', 'staff.session.revoke_all', 'breakglass.request', 'breakglass.approve', 'breakglass.issue', 'terms.confirm', 'terms.withdraw', 'terms.grant', 'terms.close'))
--> statement-breakpoint
CREATE FUNCTION staff_terms_tasks(p_actor uuid) RETURNS TABLE (id uuid, url text, kind text, entries text[], old_hash text, new_hash text, opened_at timestamptz, closed_at timestamptz, closed_by_email text, note text, old_text text, new_text text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND (s."terms_confirmer" OR s."role" = 'admin')) THEN
    RAISE EXCEPTION 'a confirmer or an admin is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT t."id", t."url", t."kind", t."entries", t."old_hash", t."new_hash", t."opened_at", t."closed_at", u."email", t."note",
         CASE WHEN t."closed_at" IS NULL AND t."kind" = 'changed' THEN
           (SELECT p."normalised_text" FROM "terms_page_snapshots" p WHERE p."url" = t."url" AND p."text_hash" = t."old_hash" ORDER BY p."fetched_at" DESC LIMIT 1) END,
         CASE WHEN t."closed_at" IS NULL AND t."kind" = 'changed' THEN
           (SELECT p."normalised_text" FROM "terms_page_snapshots" p WHERE p."url" = t."url" AND p."text_hash" = t."new_hash" ORDER BY p."fetched_at" DESC LIMIT 1) END
    FROM "terms_review_tasks" t LEFT JOIN "staff_users" u ON u."id" = t."closed_by"
   WHERE t."closed_at" IS NULL
      OR t."id" IN (SELECT c."id" FROM "terms_review_tasks" c WHERE c."closed_at" IS NOT NULL ORDER BY c."closed_at" DESC, c."id" LIMIT 20)
   ORDER BY (t."closed_at" IS NOT NULL), t."opened_at" DESC, t."id" LIMIT 120;
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_tasks(uuid) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_tasks(uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_tasks(uuid) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION staff_terms_close_task(p_actor uuid, p_id uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
DECLARE
  v_url text;
  v_kind text;
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND (s."terms_confirmer" OR s."role" = 'admin') AND EXISTS (SELECT 1 FROM "staff_security_keys" k WHERE k."staff_user_id" = s."id" AND k."revoked_at" IS NULL)) THEN
    RAISE EXCEPTION 'a confirmer or an admin with a security key is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'the note must be 10 to 500 characters' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "terms_review_tasks" SET "closed_at" = now(), "closed_by" = p_actor, "note" = btrim(p_note)
   WHERE "id" = p_id AND "closed_at" IS NULL
  RETURNING "url", "kind" INTO v_url, v_kind;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no open task with that id' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM app_staff_audit(p_actor, 'terms.close', 'id=' || p_id::text || ' kind=' || v_kind || ' url=' || v_url);
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_close_task(uuid, uuid, text) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_close_task(uuid, uuid, text) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_close_task(uuid, uuid, text) TO autopilot_support
--> statement-breakpoint
CREATE FUNCTION staff_terms_effective(p_actor uuid) RETURNS TABLE (system text, employer text, entry_hash text, capacity text, confirmed_by uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.auth_lookup = ''
  SET app.billing_lookup = ''
  SET app.gmail_lookup = ''
  SET app.support_user = ''
  SET app.support_scope = ''
  SET app.support_check = ''
  SET app.audio_sweep = ''
  SET app.job_closure = ''
  SET app.llm_budget = ''
  SET app.enrich_demand = ''
  SET app.notify_lookup = ''
  SET app.files_sweep = ''
  SET app.outbox_admin = ''
  SET app.match_fanout = ''
  SET app.ops_metrics = ''
  SET app.email_fingerprint = ''
  SET app.audit_export = ''
  SET app.account_flags = ''
  SET app.posting_clear = ''
  SET app.push_token_claim = ''
  SET app.employer_user_id = ''
  SET app.employer_org_id = ''
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT s."id" FROM "staff_users" s
     WHERE s."id" = p_actor AND s."disabled_at" IS NULL AND (s."terms_confirmer" OR s."role" = 'admin')) THEN
    RAISE EXCEPTION 'a confirmer or an admin is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The same rows the API and workers see through terms_active_confirmations(), so the page shows what
  -- SubmitGate will actually decide on: not withdrawn, confirmer active and still holding the grant.
  RETURN QUERY
  SELECT c."system", c."employer", c."entry_hash", c."capacity", c."confirmed_by"
    FROM "submission_terms_confirmations" c JOIN "staff_users" u ON u."id" = c."confirmed_by"
   WHERE c."withdrawn_at" IS NULL AND u."disabled_at" IS NULL AND u."terms_confirmer"
   ORDER BY c."system", c."employer" NULLS FIRST, c."entry_hash";
END $$
--> statement-breakpoint
ALTER FUNCTION staff_terms_effective(uuid) OWNER TO autopilot_migrator
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_terms_effective(uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION staff_terms_effective(uuid) TO autopilot_support
