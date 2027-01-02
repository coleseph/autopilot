-- T-830 AC 4: a Lever board on the EU instance has its own source key, ats:lever:eu:<slug>, so the
-- same slug on us and eu is never folded into one source. US keys do not move. The function is
-- replaced whole (0158 and 0199 stay as merged; the Teamtailor case of 0199, T-973 part 3, is kept) and the EU boards already stored take the new key.
CREATE OR REPLACE FUNCTION app_source_key(p_ats text, p_slug text, p_url text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_ats = 'ashby' THEN 'ats:ashby:' || p_slug
    WHEN p_ats = 'lever' AND p_url ~* '^https?://(jobs|api)\.eu\.lever\.co([/:?#]|$)'
      THEN 'ats:lever:eu:' || lower(p_slug)
    WHEN p_ats IN ('greenhouse', 'lever', 'smartrecruiters', 'workable', 'recruitee', 'teamtailor')
      THEN 'ats:' || p_ats || ':' || lower(p_slug)
    WHEN p_ats = 'jsonld'
      THEN 'site:' || regexp_replace(
             lower(coalesce(substring(p_url from '^https?://(?:[^/?#@]*@)?([^/:?#]+)'), p_slug)),
             '^www\.', '')
    ELSE 'feed:' || p_ats || ':' || p_slug
  END
$$;
--> statement-breakpoint
UPDATE "company_boards" SET "source_key" = app_source_key("ats", "slug", "url")
 WHERE "ats" = 'lever' AND "url" ~* '^https?://(jobs|api)\.eu\.lever\.co([/:?#]|$)'
   AND "source_key" IS DISTINCT FROM app_source_key("ats", "slug", "url");
