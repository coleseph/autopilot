-- CO-27 (AB-06): act on the shared-mailbox signal. Expand only; flag only, never a block.
--
-- account_flags: one row per user and kind when CO-24 saw the account's mailbox held by another
-- account. No role but the migration owner can read or write it, and that only while a function
-- below holds the gate app.account_flags: a user cannot read their own flag, so nothing in any
-- response can reveal that another account exists. The flag costs only abuse-sensitive weight:
-- a flagged account is not "established" for posting reports (CO-26) and does not count toward the
-- k>=5 exemplar promotion. Support clears it with a grant, a ticket and an audit row.
CREATE TABLE "account_flags" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"cleared_at" timestamp with time zone,
	"cleared_by" uuid,
	"cleared_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_flags_kind_ck" CHECK ("account_flags"."kind" in ('shared_mailbox')),
	CONSTRAINT "account_flags_cleared_ck" CHECK (("account_flags"."cleared_at" is null) = ("account_flags"."cleared_ref" is null))
);
--> statement-breakpoint
ALTER TABLE "account_flags" ADD CONSTRAINT "account_flags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_flags_user_kind_key" ON "account_flags" USING btree ("user_id","kind");--> statement-breakpoint
CREATE TRIGGER "account_flags_set_updated_at" BEFORE UPDATE ON "account_flags" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
ALTER TABLE "account_flags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_flags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- No policy and no grant for the app, worker or analytics roles: default deny. Only the owner role,
-- through the gate, and only these columns.
GRANT SELECT ("user_id", "kind", "cleared_at", "cleared_by") ON "account_flags" TO autopilot_migrator;--> statement-breakpoint
GRANT INSERT ("user_id", "kind") ON "account_flags" TO autopilot_migrator;--> statement-breakpoint
GRANT UPDATE ("cleared_at", "cleared_by", "cleared_ref", "updated_at") ON "account_flags" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "account_flags_gate" ON "account_flags" FOR ALL TO autopilot_migrator
  USING (current_setting('app.account_flags', true) = 'on')
  WITH CHECK (current_setting('app.account_flags', true) = 'on');
--> statement-breakpoint
-- Is this account flagged? Server-side only: it is granted to nobody, and the functions below call
-- it as the owner.
CREATE FUNCTION app_account_is_flagged(p_user uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
DECLARE
  v_flagged boolean;
BEGIN
  PERFORM set_config('app.account_flags', 'on', true);
  SELECT EXISTS (
    SELECT 1 FROM "account_flags" f WHERE f."user_id" = p_user AND f."cleared_at" IS NULL
  ) INTO v_flagged;
  PERFORM set_config('app.account_flags', '', true);
  RETURN v_flagged;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_account_is_flagged(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_account_is_flagged(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Flag the CURRENT user (CO-24 calls it for the account whose change raised the signal). A flag
-- support cleared comes back only when a later change raises the signal again. Returns true when a
-- flag was set or restored.
CREATE FUNCTION app_flag_shared_mailbox(p_user uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF p_user IS NULL OR p_user IS DISTINCT FROM app_current_user_id() THEN
    RAISE EXCEPTION 'an account can only be flagged for the current user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.account_flags', 'on', true);
  INSERT INTO "account_flags" ("user_id", "kind") VALUES (p_user, 'shared_mailbox')
  ON CONFLICT ("user_id", "kind") DO UPDATE
    SET "cleared_at" = NULL, "cleared_by" = NULL, "cleared_ref" = NULL
    WHERE "account_flags"."cleared_at" IS NOT NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('app.account_flags', '', true);
  RETURN v_rows > 0;
END $$;
--> statement-breakpoint
ALTER FUNCTION app_flag_shared_mailbox(uuid) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_flag_shared_mailbox(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_flag_shared_mailbox(uuid) TO autopilot_app, autopilot_worker;
--> statement-breakpoint
-- The support audit policy lists the actions a support function may record. Add this one to the
-- list as it stands (other migrations extend the same list), instead of restating it.
DO $$
DECLARE c text;
BEGIN
  SELECT pol.with_check INTO c FROM pg_policies pol
   WHERE pol.schemaname = 'public' AND pol.tablename = 'audit_events' AND pol.policyname = 'audit_events_support_insert';
  IF c IS NULL OR position('support.billing.allow_card' IN c) = 0 THEN
    RAISE EXCEPTION 'audit_events_support_insert has an unexpected shape';
  END IF;
  IF position('support.flag_clear' IN c) = 0 THEN
    c := replace(c, '''support.billing.allow_card''::text', '''support.billing.allow_card''::text, ''support.flag_clear''::text');
    IF position('support.flag_clear' IN c) = 0 THEN
      RAISE EXCEPTION 'audit_events_support_insert: the allow-list could not be extended (unexpected deparse)';
    END IF;
    EXECUTE format('ALTER POLICY "audit_events_support_insert" ON "audit_events" WITH CHECK (%s)', c);
  END IF;
END $$;
--> statement-breakpoint
-- Support clears a flag: needs the user's active account grant, a ticket reference, and at most 20
-- clears an hour per staff member. The audit row is written in the same call.
CREATE FUNCTION support_clear_account_flag(p_user uuid, p_grant uuid, p_ticket text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  -- A support function owns the support gates (app_support_authorize leaves them set), so it does not pin them.
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
DECLARE
  v_staff uuid := nullif(current_setting('app.staff_id', true), '')::uuid;
  v_rows integer;
  v_recent integer;
BEGIN
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a support ticket reference is required' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app_support_authorize(p_user, p_grant, 'account');
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'support identity required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Serialize one staff member's clears so parallel calls cannot each pass the limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('support_clear_account_flag:' || v_staff::text, 0));
  PERFORM set_config('app.account_flags', 'on', true);
  -- The count uses cleared_by on the rows still cleared; a flag raised again drops out of it, which
  -- only happens on a fresh signal.
  SELECT count(*) INTO v_recent FROM "account_flags" f
   WHERE f."cleared_by" = v_staff AND f."cleared_at" > now() - interval '1 hour';
  IF v_recent >= 20 THEN
    PERFORM set_config('app.account_flags', '', true);
    RAISE EXCEPTION 'too many flag clears this hour' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO "audit_events" ("user_id", "actor", "action", "target_type", "target_id", "reason", "trace_id")
    VALUES (p_user, 'support:' || v_staff::text, 'support.flag_clear', 'user', p_user::text,
            'support_ticket', nullif(current_setting('app.trace_id', true), ''));
  UPDATE "account_flags" SET "cleared_at" = now(), "cleared_by" = v_staff, "cleared_ref" = p_ticket
   WHERE "user_id" = p_user AND "kind" = 'shared_mailbox' AND "cleared_at" IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('app.account_flags', '', true);
  PERFORM app_support_close();
  RETURN v_rows > 0;
END $$;
--> statement-breakpoint
ALTER FUNCTION support_clear_account_flag(uuid, uuid, text) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION support_clear_account_flag(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION support_clear_account_flag(uuid, uuid, text) TO autopilot_support;
--> statement-breakpoint
-- CO-26's rule gains one clause: a flagged account is not established. CREATE OR REPLACE resets the
-- SET list, so every gate is pinned again. Owner and grants are kept.
CREATE OR REPLACE FUNCTION app_user_is_established(p_user uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
BEGIN
  RETURN coalesce(
    (SELECT min(o."created_at") < now() - interval '14 days' AND count(*) >= 10
       FROM "question_observations" o WHERE o."user_id" = p_user),
    false) AND NOT app_account_is_flagged(p_user);
END $$;
--> statement-breakpoint
-- The k>=5 promotion counts only established accounts that are not flagged, so one person with
-- several plus-address accounts cannot promote their own answer. Same body as 0007 plus the clause.
CREATE OR REPLACE FUNCTION app_intent_exemplar_candidates(
  established_before timestamptz,
  min_observations integer,
  min_accounts integer,
  max_rows integer
) RETURNS TABLE (intent_id uuid, normalized_text text, established_accounts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET app.billing_lookup = '' SET app.gmail_lookup = '' SET app.auth_lookup = ''
  SET app.support_user = '' SET app.support_scope = '' SET app.support_check = ''
  SET app.audio_sweep = '' SET app.job_closure = '' SET app.llm_budget = '' SET app.notify_lookup = ''
  SET app.files_sweep = '' SET app.outbox_admin = '' SET app.enrich_demand = ''
  SET app.match_fanout = '' SET app.ops_metrics = '' SET app.audit_export = ''
  SET app.email_fingerprint = '' SET app.account_flags = ''
AS $$
BEGIN
  IF app_current_system_scope() IS DISTINCT FROM 'intent_catalog' THEN
    RAISE EXCEPTION 'app_intent_exemplar_candidates needs the intent_catalog scope' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  WITH established AS (
    SELECT o."user_id"
    FROM "question_observations" o
    GROUP BY o."user_id"
    HAVING min(o."created_at") < established_before AND count(*) >= min_observations
       AND NOT app_account_is_flagged(o."user_id")
  )
  SELECT o."intent_id", o."normalized_text", count(DISTINCT o."user_id")::integer
  FROM "question_observations" o
  JOIN established e ON e."user_id" = o."user_id"
  WHERE o."method" = 'user' AND o."intent_id" IS NOT NULL AND o."normalized_text" IS NOT NULL
  GROUP BY o."intent_id", o."normalized_text"
  HAVING count(DISTINCT o."user_id") >= greatest(min_accounts, 2)
  ORDER BY 3 DESC, 2
  LIMIT least(max_rows, 1000);
END
$$;
--> statement-breakpoint
-- The new gate is pinned on every other definer function too.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET app.account_flags = ''''', r.fn);
  END LOOP;
END $$;
--> statement-breakpoint
COMMENT ON TABLE "account_flags" IS 'owner=system item=T-510';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."kind" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."cleared_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."cleared_by" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."cleared_ref" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "account_flags"."updated_at" IS 'class=S1 flags=';
