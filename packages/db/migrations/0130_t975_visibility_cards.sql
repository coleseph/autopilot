-- T-975 part 1: candidate visibility, data and the card (docs/design/T-975.md D2-D4, expand only).
--   * candidate_visibility and candidate_visibility_blocks are the candidate's own rows (RLS on user_id).
--   * shared_candidate_cards has no user id and no grant to any role; shared_candidate_card_stats holds
--     counts only. Only the SECURITY DEFINER functions below, owned by autopilot_migrator, touch them.
--   * app_visibility_write_card is the only writer of a card. It takes the user from app_current_user_id(),
--     never from an argument, and refuses a card whose whole tuple matches fewer than k = 10 cards.
CREATE TABLE "candidate_visibility" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'withdrawn' NOT NULL,
	"chosen_facts" jsonb NOT NULL,
	"opted_in_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"card_id" uuid,
	"reminders_sent" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_visibility_status_ck" CHECK ("status" in ('active', 'expired', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "candidate_visibility_blocks" (
	"id" uuid PRIMARY KEY DEFAULT uuid_generate_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_visibility_blocks_user_company_key" UNIQUE ("user_id", "company_id"),
	CONSTRAINT "candidate_visibility_blocks_source_ck" CHECK ("source" in ('current_job', 'past_job', 'added'))
);
--> statement-breakpoint
CREATE TABLE "shared_candidate_cards" (
	"card_id" uuid PRIMARY KEY NOT NULL,
	"role_family_id" uuid NOT NULL,
	"level_band" text NOT NULL,
	"skill_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"region_code" text,
	"work_modes" text[] DEFAULT '{}'::text[] NOT NULL,
	"relocation_ok" boolean,
	"active_this_month" boolean,
	"visible" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"blocked_company_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"blocked_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"built_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_candidate_cards_band_ck" CHECK ("level_band" in ('entry', 'mid', 'senior', 'staff_plus')),
	CONSTRAINT "shared_candidate_cards_skills_ck" CHECK (cardinality("skill_keys") <= 5)
);
--> statement-breakpoint
CREATE TABLE "shared_candidate_card_stats" (
	"role_family_id" uuid NOT NULL,
	"level_band" text NOT NULL,
	"region_code" text NOT NULL,
	"card_count" integer NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_candidate_card_stats_pk" PRIMARY KEY ("role_family_id", "level_band", "region_code")
);
--> statement-breakpoint
ALTER TABLE "candidate_visibility" ADD CONSTRAINT "candidate_visibility_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_visibility_blocks" ADD CONSTRAINT "candidate_visibility_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_visibility_blocks" ADD CONSTRAINT "candidate_visibility_blocks_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_visibility_blocks_company_idx" ON "candidate_visibility_blocks" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_visibility_user_key" ON "candidate_visibility" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_visibility_card_key" ON "candidate_visibility" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "candidate_visibility_expiry_idx" ON "candidate_visibility" USING btree ("expires_at") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "shared_candidate_cards_group_idx" ON "shared_candidate_cards" USING btree ("role_family_id","level_band","region_code");--> statement-breakpoint
CREATE INDEX "shared_candidate_cards_skills_idx" ON "shared_candidate_cards" USING gin ("skill_keys");--> statement-breakpoint
CREATE INDEX "shared_candidate_cards_modes_idx" ON "shared_candidate_cards" USING gin ("work_modes");--> statement-breakpoint
CREATE INDEX "shared_candidate_cards_blocked_idx" ON "shared_candidate_cards" USING gin ("blocked_company_ids");--> statement-breakpoint
CREATE INDEX "shared_candidate_cards_domains_idx" ON "shared_candidate_cards" USING gin ("blocked_domains");--> statement-breakpoint
CREATE INDEX "shared_candidate_cards_expiry_idx" ON "shared_candidate_cards" USING btree ("expires_at");--> statement-breakpoint
CREATE TRIGGER "candidate_visibility_set_updated_at" BEFORE UPDATE ON "candidate_visibility" FOR EACH ROW EXECUTE FUNCTION app_set_updated_at();--> statement-breakpoint
-- Candidate-side tables: RLS in the same migration.
ALTER TABLE "candidate_visibility" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "candidate_visibility" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "candidate_visibility_blocks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "candidate_visibility_blocks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "candidate_visibility_user_isolation" ON "candidate_visibility" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "candidate_visibility_blocks_user_isolation" ON "candidate_visibility_blocks" FOR ALL TO autopilot_app, autopilot_worker USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "candidate_visibility" TO autopilot_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "candidate_visibility_blocks" TO autopilot_app;--> statement-breakpoint
GRANT SELECT ON "candidate_visibility" TO autopilot_worker;--> statement-breakpoint
GRANT SELECT ON "candidate_visibility_blocks" TO autopilot_worker;--> statement-breakpoint
-- The definers' owner reads the caller's own row and block list, and sets only the card link.
CREATE POLICY "candidate_visibility_definers" ON "candidate_visibility" FOR ALL TO autopilot_migrator USING ("user_id" = app_current_user_id()) WITH CHECK ("user_id" = app_current_user_id());--> statement-breakpoint
CREATE POLICY "candidate_visibility_blocks_definers" ON "candidate_visibility_blocks" FOR SELECT TO autopilot_migrator USING ("user_id" = app_current_user_id());--> statement-breakpoint
GRANT SELECT ON "candidate_visibility" TO autopilot_migrator;--> statement-breakpoint
GRANT UPDATE ("card_id") ON "candidate_visibility" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ON "candidate_visibility_blocks" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id", "domain") ON "companies" TO autopilot_migrator;--> statement-breakpoint
GRANT SELECT ("id") ON "title_families" TO autopilot_migrator;--> statement-breakpoint
-- Card tables: no role but the definers' owner. RLS is on and forced as a second wall.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shared_candidate_cards', 'shared_candidate_card_stats']
  LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO autopilot_migrator', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO autopilot_migrator USING (true) WITH CHECK (true)', t || '_definers', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_visibility_match_count(p_family uuid, p_band text, p_region text, p_skills text[], p_modes text[], p_exclude uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER STABLE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
AS $$
BEGIN
  IF app_current_user_id() IS NULL THEN
    RAISE EXCEPTION 'a signed-in user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_region IS NOT NULL AND p_region !~ '^[A-Za-z0-9/_-]{1,80}$' THEN
    RAISE EXCEPTION 'invalid region' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (SELECT count(*)::integer FROM shared_candidate_cards c
    WHERE c.role_family_id = p_family AND c.level_band = p_band AND c.expires_at > now()
      AND (p_exclude IS NULL OR c.card_id <> p_exclude)
      AND (p_region IS NULL OR c.region_code = p_region OR starts_with(c.region_code, p_region || '/'))
      AND c.skill_keys @> coalesce(p_skills, '{}'::text[])
      AND (cardinality(coalesce(p_modes, '{}'::text[])) = 0 OR c.work_modes && p_modes));
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_visibility_write_card(p_card jsonb, p_hold boolean DEFAULT false) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
AS $$
DECLARE
  v_user uuid := app_current_user_id();
  v_vis candidate_visibility%ROWTYPE;
  v_family uuid;
  v_band text;
  v_skills text[];
  v_modes text[];
  v_region text;
  v_card uuid;
  v_ids uuid[];
  v_domains text[];
  v_visible boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'a signed-in user is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_vis FROM candidate_visibility WHERE user_id = v_user FOR UPDATE;
  IF NOT FOUND OR v_vis.status <> 'active' OR v_vis.expires_at IS NULL OR v_vis.expires_at <= now() THEN
    -- Not visible: no card may stand.
    IF FOUND AND v_vis.card_id IS NOT NULL THEN
      DELETE FROM shared_candidate_cards WHERE card_id = v_vis.card_id;
      UPDATE candidate_visibility SET card_id = NULL WHERE user_id = v_user;
    END IF;
    IF p_card IS NULL THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'visibility is not active' USING ERRCODE = 'check_violation';
  END IF;
  IF p_card IS NULL OR jsonb_typeof(p_card) <> 'object' THEN
    IF v_vis.card_id IS NOT NULL THEN
      DELETE FROM shared_candidate_cards WHERE card_id = v_vis.card_id;
      UPDATE candidate_visibility SET card_id = NULL WHERE user_id = v_user;
    END IF;
    RETURN NULL;
  END IF;
  v_family := (p_card ->> 'roleFamilyId')::uuid;
  v_band := p_card ->> 'levelBand';
  v_region := p_card ->> 'regionCode';
  SELECT coalesce(array_agg(lower(btrim(x))), '{}') INTO v_skills FROM jsonb_array_elements_text(coalesce(p_card -> 'skillKeys', '[]'::jsonb)) x;
  SELECT coalesce(array_agg(x), '{}') INTO v_modes FROM jsonb_array_elements_text(coalesce(p_card -> 'workModes', '[]'::jsonb)) x;
  IF v_band NOT IN ('entry', 'mid', 'senior', 'staff_plus')
     OR cardinality(v_skills) > 5
     OR EXISTS (SELECT 1 FROM unnest(v_skills) s WHERE s !~ '^[a-z0-9 +#./-]{1,40}$')
     OR NOT (v_modes <@ ARRAY['remote', 'hybrid', 'onsite'])
     OR (v_region IS NOT NULL AND v_region !~ '^[A-Za-z0-9_-]{1,40}(/[A-Za-z0-9_-]{1,40}){0,2}$')
     OR NOT EXISTS (SELECT 1 FROM title_families WHERE id = v_family) THEN
    RAISE EXCEPTION 'invalid card' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- One writer per group at a time, so two cards cannot each count the other as the tenth.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_family::text || '/' || v_band, 975));
  v_visible := NOT coalesce(p_hold, false);
  IF v_visible AND app_visibility_match_count(v_family, v_band, v_region, v_skills, v_modes, v_vis.card_id) + 1 < 10 THEN
    RAISE EXCEPTION 'group too small' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT v_visible AND (cardinality(v_skills) > 0 OR cardinality(v_modes) > 0 OR position('/' IN coalesce(v_region, '')) > 0) THEN
    RAISE EXCEPTION 'a held card is the coarsest one' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(array_agg(b.company_id), '{}'), coalesce(array_agg(DISTINCT lower(co.domain)) FILTER (WHERE co.domain IS NOT NULL AND co.domain <> ''), '{}')
    INTO v_ids, v_domains
    FROM candidate_visibility_blocks b JOIN companies co ON co.id = b.company_id
    WHERE b.user_id = v_user;
  v_card := coalesce(v_vis.card_id, gen_random_uuid());
  INSERT INTO shared_candidate_cards (card_id, role_family_id, level_band, skill_keys, region_code, work_modes,
      relocation_ok, active_this_month, visible, expires_at, blocked_company_ids, blocked_domains, built_at)
    VALUES (v_card, v_family, v_band, v_skills, v_region, v_modes,
      (p_card ->> 'relocationOk')::boolean, (p_card ->> 'activeThisMonth')::boolean, v_visible, v_vis.expires_at, v_ids, v_domains, now())
    ON CONFLICT (card_id) DO UPDATE SET role_family_id = EXCLUDED.role_family_id, level_band = EXCLUDED.level_band,
      skill_keys = EXCLUDED.skill_keys, region_code = EXCLUDED.region_code, work_modes = EXCLUDED.work_modes,
      relocation_ok = EXCLUDED.relocation_ok, active_this_month = EXCLUDED.active_this_month, visible = EXCLUDED.visible, expires_at = EXCLUDED.expires_at,
      blocked_company_ids = EXCLUDED.blocked_company_ids, blocked_domains = EXCLUDED.blocked_domains, built_at = EXCLUDED.built_at;
  UPDATE candidate_visibility SET card_id = v_card WHERE user_id = v_user;
  -- The first k candidates of a group appear together: any held card whose coarsest tuple now has k
  -- cards turns visible in this statement. Only visibility changes, never a card's content.
  UPDATE shared_candidate_cards h SET visible = true
    WHERE h.role_family_id = v_family AND h.level_band = v_band AND NOT h.visible AND h.expires_at > now()
      AND app_visibility_match_count(h.role_family_id, h.level_band, h.region_code, h.skill_keys, h.work_modes, h.card_id) + 1 >= 10;
  RETURN v_card;
END
$$;
--> statement-breakpoint
CREATE FUNCTION app_visibility_refresh_stats() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER VOLATILE PARALLEL UNSAFE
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
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
AS $$
DECLARE v_rows integer;
BEGIN
  IF nullif(current_setting('app.system_scope', true), '') IS DISTINCT FROM 'visibility_stats' THEN
    RAISE EXCEPTION 'visibility_stats scope required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM shared_candidate_card_stats;
  INSERT INTO shared_candidate_card_stats (role_family_id, level_band, region_code, card_count)
    SELECT role_family_id, level_band, coalesce(region_code, ''), count(*)::integer
    FROM shared_candidate_cards WHERE expires_at > now() AND visible
    GROUP BY role_family_id, level_band, coalesce(region_code, '');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END
$$;
--> statement-breakpoint
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app_visibility_match_count(uuid, text, text, text[], text[], uuid)',
    'app_visibility_write_card(jsonb, boolean)',
    'app_visibility_refresh_stats()']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO autopilot_migrator', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visibility_match_count(uuid, text, text, text[], text[], uuid) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visibility_write_card(jsonb, boolean) TO autopilot_app, autopilot_worker;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visibility_refresh_stats() TO autopilot_worker;
--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."status" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."chosen_facts" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."opted_in_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."withdrawn_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."card_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."reminders_sent" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility"."updated_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility_blocks"."id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility_blocks"."user_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility_blocks"."company_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility_blocks"."source" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "candidate_visibility_blocks"."created_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."card_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."role_family_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."level_band" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."skill_keys" IS 'class=S1 flags=F';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."region_code" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."work_modes" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."relocation_ok" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."active_this_month" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."visible" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."expires_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."blocked_company_ids" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."blocked_domains" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_cards"."built_at" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_card_stats"."role_family_id" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_card_stats"."level_band" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_card_stats"."region_code" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_card_stats"."card_count" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "shared_candidate_card_stats"."refreshed_at" IS 'class=S0 flags=';
