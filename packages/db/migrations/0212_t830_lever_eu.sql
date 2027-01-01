-- T-830 AC 4: a Lever board on the EU host (jobs.eu.lever.co, api.eu.lever.co) is crawled from its
-- own host key, so it has its own budget apart from api.lever.co. Only the host key changes: the
-- function gets one more case, and the lever boards already stored with an EU address take the new
-- key. No column changes (expand only). It also keeps the Teamtailor case of 0199 (T-973 part 3),
-- because this function is replaced whole.
CREATE OR REPLACE FUNCTION app_crawl_host_key(p_ats text, p_slug text, p_url text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_ats = 'lever' AND p_url ~* '^https?://(jobs|api)\.eu\.lever\.co([/:?#]|$)' THEN 'api.eu.lever.co'
    ELSE CASE p_ats
      WHEN 'greenhouse' THEN 'boards-api.greenhouse.io'
      WHEN 'lever' THEN 'api.lever.co'
      WHEN 'ashby' THEN 'api.ashbyhq.com'
      WHEN 'smartrecruiters' THEN 'api.smartrecruiters.com'
      WHEN 'workable' THEN 'apply.workable.com'
      WHEN 'recruitee' THEN lower(p_slug) || '.recruitee.com'
      WHEN 'teamtailor' THEN lower(p_slug) || '.teamtailor.com'
      WHEN 'hn_whos_hiring' THEN 'hn.algolia.com'
      WHEN 'the_muse' THEN 'www.themuse.com'
      WHEN 'arbeitnow' THEN 'www.arbeitnow.com'
      WHEN 'adzuna' THEN 'api.adzuna.com'
      WHEN 'usajobs' THEN 'data.usajobs.gov'
      ELSE coalesce(lower(substring(p_url from '^https?://([^/:?#@]+)')), 'unknown')
    END
  END
$$;
--> statement-breakpoint
UPDATE "company_boards" SET "host_key" = 'api.eu.lever.co'
  WHERE "ats" = 'lever' AND "url" ~* '^https?://(jobs|api)\.eu\.lever\.co([/:?#]|$)' AND "host_key" IS DISTINCT FROM 'api.eu.lever.co';
