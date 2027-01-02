-- T-973 part 3: Teamtailor joins the hiring systems the crawler reads. Two functions learn the new
-- system; no table changes and no row is rewritten, because no Teamtailor board exists before this
-- release (nothing could add one: the registry knew no reader for it).
--
--   * app_crawl_host_key: a Teamtailor board is read from the employer's own host,
--     `<slug>.teamtailor.com`, as a Recruitee board is. Its lane stays `company_site` (the ELSE of
--     app_crawl_lane), like Recruitee's, because every employer is a host of its own.
--   * app_source_key: the key is `ats:teamtailor:<slug>`, lower case, as for the other systems but
--     Ashby. Without this the board would get a `feed:` key, which is for feed readers that are
--     not boards.
--
-- packages/sources/src/core/lanes.ts (`hostKeyOf`) and registry/identity.ts (`boardSourceKey`) are
-- the same mappings in TypeScript; lanes.int.test.ts and source-key.int.test.ts prove they agree.
-- The previous release never stores a Teamtailor board, so both answers are unchanged for it.
CREATE OR REPLACE FUNCTION app_crawl_host_key(p_ats text, p_slug text, p_url text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_ats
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
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_source_key(p_ats text, p_slug text, p_url text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_ats = 'ashby' THEN 'ats:ashby:' || p_slug
    WHEN p_ats IN ('greenhouse', 'lever', 'smartrecruiters', 'workable', 'recruitee', 'teamtailor')
      THEN 'ats:' || p_ats || ':' || lower(p_slug)
    WHEN p_ats = 'jsonld'
      THEN 'site:' || regexp_replace(
             lower(coalesce(substring(p_url from '^https?://(?:[^/?#@]*@)?([^/:?#]+)'), p_slug)),
             '^www\.', '')
    ELSE 'feed:' || p_ats || ':' || p_slug
  END
$$;
