-- T-831: matching finds the right jobs among 500,000 (closes F-58).
--
-- 1. The vector index is rebuilt with ef_construction 200. With the default (64) the filtered
--    search stays at 0.945 recall at 200 however wide it looks; with 200 it reaches 0.99 at the same
--    speed (docs/runbooks/match-recall.md). The new index is built before the old one goes, so a
--    search always has one. The table is small before launch; once it holds production volume an
--    index change builds CONCURRENTLY in a migration of its own (docs/runbooks/migrations.md).
-- 2. Two indexes on job_locations serve the exact search over a small area: by state and city, and
--    by coordinates for a radius.
--
-- 3. The search needs pgvector 0.8.0 or later (hnsw.iterative_scan). A database made with an older
--    one is brought up to the installed version here, when the role running this owns the extension;
--    on RDS the master does that in the bootstrap (packages/db/src/bootstrap.ts). The migration
--    stops if the version is still too old.
--
-- Expand only for the code: the release before this one reads neither index by name.
DO $$
BEGIN
  -- Only a database made with an older pgvector is updated, and only its owner may do that: on RDS
  -- the master owns the extension and updates it in the bootstrap, so the migrator never runs this.
  IF (SELECT string_to_array(split_part(extversion, '-', 1), '.')::int[] < ARRAY[0, 8, 0]
        FROM pg_extension WHERE extname = 'vector') THEN
    BEGIN
      ALTER EXTENSION vector UPDATE;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL; -- not the owner: the check below says what to run
    END;
  END IF;
  IF (SELECT string_to_array(split_part(extversion, '-', 1), '.')::int[] < ARRAY[0, 8, 0]
        FROM pg_extension WHERE extname = 'vector') THEN
    RAISE EXCEPTION 'T-831 needs pgvector 0.8.0 or later; this database has %. As the owner of the extension (the RDS master), run the database bootstrap or ALTER EXTENSION vector UPDATE, then migrate again',
      (SELECT extversion FROM pg_extension WHERE extname = 'vector');
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX "job_embeddings_vector_ef200_idx" ON "job_embeddings" USING hnsw ("vector" vector_cosine_ops) WITH (m = 16, ef_construction = 200);--> statement-breakpoint
DROP INDEX "job_embeddings_vector_idx";--> statement-breakpoint
CREATE INDEX "job_locations_region_city_idx" ON "job_locations" USING btree ("region", "city");--> statement-breakpoint
CREATE INDEX "job_locations_lat_lon_idx" ON "job_locations" USING btree ("lat", "lon") WHERE "job_locations"."lat" is not null;
