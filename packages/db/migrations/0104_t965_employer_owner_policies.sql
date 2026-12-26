-- T-965 part 2 (watchdog condition on #752): a viewer is read-only at the database, and only an
-- owner manages the organisation. RESTRICTIVE policies are ANDed with the permissive ones of 0102,
-- so they only take away: membership delete and role change, organisation rename, and invitation
-- create and revoke need the caller's live role in the current organisation to be `owner`.
-- Expand only: one new definer function and six policies; nothing existing changes.
--
-- The role comes from app_current_employer_role(), a STABLE definer shaped like
-- app_current_employer_org(): the caller's role from a live membership, or NULL. Like that one it
-- reads the employer settings on purpose, so it is left out of the employer-setting pins.
CREATE FUNCTION app_current_employer_role() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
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
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
  SELECT m.role
    FROM employer_memberships m JOIN employer_users u ON u.id = m.employer_user_id
   WHERE m.org_id = nullif(current_setting('app.employer_org_id', true), '')::uuid
     AND m.employer_user_id = app_current_employer_user()
     AND u.status = 'active'
$$;
--> statement-breakpoint
ALTER FUNCTION app_current_employer_role() OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_current_employer_role() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_current_employer_role() TO autopilot_employer;
--> statement-breakpoint
CREATE POLICY "employer_memberships_owner_delete" ON "employer_memberships" AS RESTRICTIVE FOR DELETE TO autopilot_employer
  USING (app_current_employer_role() = 'owner');
--> statement-breakpoint
CREATE POLICY "employer_memberships_owner_update" ON "employer_memberships" AS RESTRICTIVE FOR UPDATE TO autopilot_employer
  USING (app_current_employer_role() = 'owner') WITH CHECK (app_current_employer_role() = 'owner');
--> statement-breakpoint
CREATE POLICY "employer_orgs_owner_update" ON "employer_orgs" AS RESTRICTIVE FOR UPDATE TO autopilot_employer
  USING (app_current_employer_role() = 'owner') WITH CHECK (app_current_employer_role() = 'owner');
--> statement-breakpoint
CREATE POLICY "employer_invitations_owner_insert" ON "employer_invitations" AS RESTRICTIVE FOR INSERT TO autopilot_employer
  WITH CHECK (app_current_employer_role() = 'owner');
--> statement-breakpoint
CREATE POLICY "employer_invitations_owner_update" ON "employer_invitations" AS RESTRICTIVE FOR UPDATE TO autopilot_employer
  USING (app_current_employer_role() = 'owner') WITH CHECK (app_current_employer_role() = 'owner');
--> statement-breakpoint
-- The last-owner trigger (0102) lets a change through when pg_trigger_depth() > 1, that is when it
-- comes from another trigger: the ON DELETE CASCADE of deleting the organisation or the employer
-- user. The employer role holds DELETE on neither table, so only the migrator or an operator can
-- take that path; deleting an employer user who is an organisation's last owner leaves that
-- organisation with no owner, and is a support decision (T-966 runbook), not an API action.
COMMENT ON FUNCTION app_employer_keep_owner() IS 'T-965 D7: refuses removing or demoting the last owner. Bypassed only by FK cascades (pg_trigger_depth() > 1) from deleting the organisation or the employer user, which the employer role cannot do.';
