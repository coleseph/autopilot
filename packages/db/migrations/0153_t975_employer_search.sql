-- T-975 part 2 (docs/design/T-975.md D4, D6, D7): the employer search, and a stricter skill key.
-- - employer_search_cards(p_key, p_filters, p_page): one audited SECURITY DEFINER function. The user
--   and the organisation come only from the transaction's GUCs through app_current_employer_user()
--   and app_current_employer_org(); no argument names either. It refuses unless the organisation is
--   verified and the user is an owner or recruiter, checks the closed filter shape, applies the
--   daily budget of 40 distinct filter sets after membership, drops every card blocked for this
--   organisation or user (claimed company, verified domain, the user's own e-mail domain) BEFORE the
--   k count, and returns nothing under 10 live matches. Cards that are not visible or are past
--   expires_at never count, so k is live at search time. Card ids are per-organisation HMACs under
--   p_key, and the order is a daily per-organisation keyed shuffle after `active this month`.
-- - app_visibility_write_card now also refuses a skill key with no letter, more than four digits, or
--   the shape of a domain or URL (watchdog condition 2 on #820).
-- The definer's owner reads only the organisation's own verified claims and its own audit rows.
GRANT SELECT ("org_id", "domain", "status") ON "employer_domain_claims" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "employer_domain_claims_search" ON "employer_domain_claims" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (org_id = app_current_employer_org());--> statement-breakpoint
GRANT SELECT ("org_id", "action", "subject_id", "created_at") ON "employer_audit_events" TO autopilot_migrator;--> statement-breakpoint
CREATE POLICY "employer_audit_events_search" ON "employer_audit_events" AS PERMISSIVE FOR SELECT TO autopilot_migrator
  USING (org_id = app_current_employer_org());--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_visibility_write_card(p_card jsonb, p_hold boolean DEFAULT false) RETURNS uuid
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
  SET app.invite_redeem = ''
  SET app.job_archive = ''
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
     OR EXISTS (SELECT 1 FROM unnest(v_skills) s
                WHERE s !~ '^[a-z0-9 +#./-]{1,40}$' OR s !~ '[a-z]'
                   OR length(regexp_replace(s, '[^0-9]', '', 'g')) > 4
                   OR replace(s, ' ', '') ~ '^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(/.*)?$')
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
CREATE FUNCTION employer_search_cards(p_key bytea, p_filters jsonb, p_page integer, p_trace text) RETURNS jsonb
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
  SET app.employer_sign_in = ''
  SET app.send_pilot = ''
  SET app.send_health = ''
  SET app.crawl_demand = ''
  SET app.detail_request = ''
  SET app.invite_redeem = ''
  SET app.job_archive = ''
  SET app.user_id = ''
  SET app.system_scope = ''
  SET app.staff_id = ''
  SET app.state_transition = ''
  SET app.trace_id = ''
AS $$
DECLARE
  v_user uuid := app_current_employer_user();
  v_org uuid := app_current_employer_org();
  v_role text := app_current_employer_role();
  v_key text;
  v_fam uuid[];
  v_bands text[];
  v_skills text[];
  v_regions text[];
  v_modes text[];
  v_canon text;
  v_hash text;
  v_domains text[];
  v_party text[];
  v_company_ids uuid[];
  v_count integer;
  v_bucket text;
  v_cards jsonb := '[]'::jsonb;
BEGIN
  -- Who is asking comes only from the transaction's GUCs, through the two membership-checked definers
  -- (#774 condition 1). Nothing in the arguments names a user or an organisation.
  IF v_user IS NULL OR v_org IS NULL OR v_role NOT IN ('owner', 'recruiter') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM employer_orgs WHERE id = v_org AND verification_status = 'verified') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_key IS NULL OR octet_length(p_key) NOT BETWEEN 32 AND 64 THEN
    RAISE EXCEPTION 'invalid key' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_trace IS NULL OR p_trace !~ '^[A-Za-z0-9:._-]{1,128}$' THEN
    RAISE EXCEPTION 'invalid trace' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_page IS NULL OR p_page NOT BETWEEN 0 AND 39 THEN
    RAISE EXCEPTION 'invalid page' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The closed filter shape: known keys only, 1 to 10 values each, every value of its own kind.
  IF p_filters IS NULL OR jsonb_typeof(p_filters) <> 'object' OR p_filters = '{}'::jsonb
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_filters) k
                 WHERE k NOT IN ('roleFamilies', 'levelBands', 'skills', 'regions', 'workModes'))
     OR EXISTS (SELECT 1 FROM jsonb_each(p_filters) e
                 WHERE jsonb_typeof(e.value) <> 'array' OR jsonb_array_length(e.value) NOT BETWEEN 1 AND 10
                    OR EXISTS (SELECT 1 FROM jsonb_array_elements(e.value) x WHERE jsonb_typeof(x) <> 'string')) THEN
    RAISE EXCEPTION 'invalid filters' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  BEGIN
    SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO v_fam FROM jsonb_array_elements_text(p_filters -> 'roleFamilies') x;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'invalid filters' USING ERRCODE = 'invalid_parameter_value';
  END;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_bands FROM jsonb_array_elements_text(p_filters -> 'levelBands') x;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_skills FROM jsonb_array_elements_text(p_filters -> 'skills') x;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_regions FROM jsonb_array_elements_text(p_filters -> 'regions') x;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_modes FROM jsonb_array_elements_text(p_filters -> 'workModes') x;
  IF coalesce(NOT (v_bands <@ ARRAY['entry', 'mid', 'senior', 'staff_plus']), false)
     OR coalesce(NOT (v_modes <@ ARRAY['remote', 'hybrid', 'onsite']), false)
     OR EXISTS (SELECT 1 FROM unnest(v_regions) r WHERE r !~ '^[A-Za-z0-9_-]{1,40}(/[A-Za-z0-9_-]{1,40}){0,2}$')
     OR EXISTS (SELECT 1 FROM unnest(v_skills) s
                WHERE s !~ '^[a-z0-9 +#./-]{1,40}$' OR s !~ '[a-z]'
                   OR length(regexp_replace(s, '[^0-9]', '', 'g')) > 4
                   OR replace(s, ' ', '') ~ '^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(/.*)?$') THEN
    RAISE EXCEPTION 'invalid filters' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The daily budget, counted here after membership (#766): 40 distinct filter sets per organisation.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_org::text, 9751));
  v_canon := concat_ws('|', coalesce(v_fam::text, ''), coalesce(v_bands::text, ''), coalesce(v_skills::text, ''),
                       coalesce(v_regions::text, ''), coalesce(v_modes::text, ''));
  v_hash := encode(app_audit_hmac(p_key, convert_to('filters|' || v_org::text || '|' || v_canon, 'UTF8')), 'hex');
  IF NOT EXISTS (SELECT 1 FROM employer_audit_events a
                  WHERE a.org_id = v_org AND a.action = 'visibility.search' AND left(a.subject_id, 64) = v_hash
                    AND a.created_at >= date_trunc('day', now()))
     AND (SELECT count(DISTINCT left(a.subject_id, 64)) FROM employer_audit_events a
           WHERE a.org_id = v_org AND a.action = 'visibility.search' AND a.created_at >= date_trunc('day', now())) >= 40 THEN
    RAISE EXCEPTION 'search budget used' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  -- Who may not see a card: the organisation's verified domains, the companies on those domains and
  -- the searching user's own e-mail domain (D6). A domain matches itself and its subdomains.
  SELECT coalesce(array_agg(DISTINCT lower(c.domain)), '{}') INTO v_domains
    FROM employer_domain_claims c WHERE c.org_id = v_org AND c.status = 'verified';
  SELECT v_domains || coalesce((SELECT array_agg(lower(split_part(u.email, '@', 2))) FROM employer_users u WHERE u.id = v_user), '{}')
    INTO v_party;
  SELECT coalesce(array_agg(co.id), '{}') INTO v_company_ids
    FROM companies co WHERE co.domain IS NOT NULL AND lower(co.domain) = ANY(v_domains);
  WITH hits AS (
    SELECT c.card_id, c.active_this_month AS active,
           encode(app_audit_hmac(p_key, convert_to('order|' || v_org::text || '|' || current_date::text || '|' || c.card_id::text, 'UTF8')), 'hex') AS ord
      FROM shared_candidate_cards c
     WHERE c.visible AND c.expires_at > now()
       AND (v_fam IS NULL OR c.role_family_id = ANY(v_fam))
       AND (v_bands IS NULL OR c.level_band = ANY(v_bands))
       AND (v_skills IS NULL OR c.skill_keys @> v_skills)
       AND (v_modes IS NULL OR c.work_modes && v_modes)
       AND (v_regions IS NULL OR EXISTS (SELECT 1 FROM unnest(v_regions) r
                                          WHERE c.region_code = r OR starts_with(c.region_code, r || '/')))
       AND NOT (c.blocked_company_ids && v_company_ids)
       AND NOT EXISTS (SELECT 1 FROM unnest(c.blocked_domains) d, unnest(v_party) p
                        WHERE p = lower(d) OR right(p, length(d) + 1) = '.' || lower(d))
  ), n AS (SELECT count(*)::integer AS n FROM hits),
  pg AS (SELECT * FROM hits ORDER BY active DESC NULLS LAST, ord LIMIT 25 OFFSET p_page * 25)
  SELECT n.n,
         CASE WHEN n.n >= 10 THEN
           (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'id', substr(replace(replace(replace(encode(app_audit_hmac(p_key, convert_to(v_org::text || ':' || c.card_id::text, 'UTF8')), 'base64'), '+', '-'), '/', '_'), '=', ''), 1, 22),
              'roleFamilyId', c.role_family_id, 'levelBand', c.level_band, 'skills', to_jsonb(c.skill_keys),
              'region', c.region_code, 'workModes', to_jsonb(c.work_modes), 'relocationOk', c.relocation_ok,
              'activeThisMonth', c.active_this_month) ORDER BY pg.active DESC NULLS LAST, pg.ord), '[]'::jsonb)
              FROM pg JOIN shared_candidate_cards c ON c.card_id = pg.card_id)
         ELSE '[]'::jsonb END
    INTO v_count, v_cards FROM n;
  v_bucket := CASE WHEN v_count < 10 THEN 'under_10' WHEN v_count < 25 THEN '10_24'
                   WHEN v_count < 50 THEN '25_49' WHEN v_count < 100 THEN '50_99' ELSE '100_plus' END;
  INSERT INTO employer_audit_events (org_id, employer_user_id, action, subject_kind, subject_id, trace_id)
    VALUES (v_org, v_user, 'visibility.search', 'filters', v_hash || ':' || v_bucket || ':' || p_page::text,
            p_trace);
  RETURN jsonb_build_object('countBucket', v_bucket, 'page', p_page, 'cards', v_cards);
END
$$;
--> statement-breakpoint
ALTER FUNCTION employer_search_cards(bytea, jsonb, integer, text) OWNER TO autopilot_migrator;--> statement-breakpoint
REVOKE ALL ON FUNCTION employer_search_cards(bytea, jsonb, integer, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION employer_search_cards(bytea, jsonb, integer, text) TO autopilot_employer;
