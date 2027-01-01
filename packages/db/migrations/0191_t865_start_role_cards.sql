-- T-865 part 3b (docs/design/T-865.md D6, D7): the view behind the sample jobs of the start page.
-- Expand only: one view and its grants.
--
-- start_role_cards has one row for each open role that may be shown to a visitor: no row for a hidden
-- role or a role without a catalogue title. It holds facts about the posting (title, company, the
-- first place, the stated yearly pay in dollars, when it was first listed) and no text, no skill list
-- and no link (D-32). The view runs as its owner, so autopilot_start_count needs SELECT on the view
-- only; security_barrier keeps any predicate of the caller from running before the filter. The owner
-- is set to autopilot_migrator here (ALTER VIEW ... OWNER, as the definer functions of 0016 do; it
-- also owns the trigger of 0144), because a view otherwise belongs to whoever runs the migration and
-- would read with the table owner's rights. The migrator gets read access to exactly the columns the
-- view names, and to nothing else of these tables. All of them are S0: public facts about postings.
GRANT SELECT ("id", "title", "role_id") ON "jobs" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("role_id", "primary_job_id", "company_id", "place_ids", "pay_min_annual", "pay_max_annual", "pay_currency", "first_listed_at") ON "job_search" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "name") ON "companies" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("id", "name", "region") ON "geo_places" TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ("role_id", "title_id", "hidden") ON "start_roles" TO autopilot_migrator;
--> statement-breakpoint
CREATE VIEW "start_role_cards" WITH (security_barrier = true) AS
  SELECT s."role_id",
         j."title",
         c."name" AS "company",
         CASE WHEN p."id" IS NULL THEN NULL
              WHEN p."region" LIKE 'US-%' THEN p."name" || ', ' || substr(p."region", 4)
              ELSE p."name" END AS "place",
         CASE WHEN js."pay_currency" = 'USD' THEN js."pay_min_annual" END AS "pay_min",
         CASE WHEN js."pay_currency" = 'USD' THEN js."pay_max_annual" END AS "pay_max",
         js."first_listed_at" AS "posted_at"
    FROM "start_roles" s
    JOIN "job_search" js ON js."role_id" = s."role_id"
    JOIN "jobs" j ON j."id" = js."primary_job_id"
    JOIN "companies" c ON c."id" = js."company_id"
    LEFT JOIN "geo_places" p ON p."id" = js."place_ids"[1]
   WHERE NOT s."hidden" AND s."title_id" IS NOT NULL;
--> statement-breakpoint
ALTER VIEW "start_role_cards" OWNER TO autopilot_migrator;
--> statement-breakpoint
GRANT SELECT ON "start_role_cards" TO autopilot_start_count;
--> statement-breakpoint
GRANT SELECT ("role_id", "title", "company", "place", "pay_min", "pay_max", "posted_at") ON "start_role_cards" TO autopilot_analytics;
--> statement-breakpoint
COMMENT ON VIEW "start_role_cards" IS 'owner=global item=T-865';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."role_id" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."title" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."company" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."place" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."pay_min" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."pay_max" IS 'class=S0 flags=';
--> statement-breakpoint
COMMENT ON COLUMN "start_role_cards"."posted_at" IS 'class=S0 flags=';
