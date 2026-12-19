-- T-205: the exemplar review queue (AB-16). Workers never read other users' observation rows.
-- They call app_intent_exemplar_candidates(), which returns only aggregates: an intent, the
-- employer-authored normalized text, and how many distinct established accounts assigned it.
-- No user_id, application_id or per-user row leaves the function, and a text is surfaced only
-- once at least two accounts saw it, so one-off custom questions stay hidden.
-- The function runs as its owner (autopilot_migrator), which may read the needed columns only
-- inside the intent_catalog system scope (FORCE RLS applies to it like any role).
GRANT SELECT ("user_id", "intent_id", "normalized_text", "method", "created_at") ON "question_observations" TO autopilot_migrator;
--> statement-breakpoint
CREATE POLICY "question_observations_intent_review_definer" ON "question_observations" FOR SELECT TO autopilot_migrator
  USING (app_current_system_scope() = 'intent_catalog');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_intent_exemplar_candidates(
  established_before timestamptz,
  min_observations integer,
  min_accounts integer,
  max_rows integer
) RETURNS TABLE (intent_id uuid, normalized_text text, established_accounts integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
ALTER FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer) OWNER TO autopilot_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_intent_exemplar_candidates(timestamptz, integer, integer, integer) TO autopilot_worker;
