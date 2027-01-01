-- T-759 AC 3: the cap on attempts running at once per hiring system, held in the database (expand
-- only). One row is one place; an attempt runs only while it holds one. The rows are seeded here:
-- 25 a system, the value of AUTO_MAX_CONCURRENT_ATTEMPTS_PER_VENDOR (a test pins the two). A place
-- is taken with FOR UPDATE SKIP LOCKED, so two launches at the same moment can never share one,
-- and a place whose holder never gave it back frees itself at `held_until`.
-- A system table: no user column. Only the worker reads or changes it, and only the two columns
-- that say who holds a place.
CREATE TABLE "auto_runner_slots" (
	"vendor" text NOT NULL,
	"slot" smallint NOT NULL,
	"attempt_id" uuid,
	"held_until" timestamp with time zone,
	CONSTRAINT "auto_runner_slots_pk" PRIMARY KEY("vendor","slot"),
	CONSTRAINT "auto_runner_slots_vendor_ck" CHECK ("auto_runner_slots"."vendor" in ('greenhouse', 'lever', 'ashby')),
	CONSTRAINT "auto_runner_slots_slot_ck" CHECK ("auto_runner_slots"."slot" between 1 and 25),
	CONSTRAINT "auto_runner_slots_held_ck" CHECK (("auto_runner_slots"."attempt_id" is null) = ("auto_runner_slots"."held_until" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "auto_runner_slots_attempt_key" ON "auto_runner_slots" USING btree ("attempt_id") WHERE attempt_id is not null;--> statement-breakpoint
INSERT INTO "auto_runner_slots" ("vendor", "slot")
  SELECT v, s FROM unnest(ARRAY['greenhouse', 'lever', 'ashby']) AS v, generate_series(1, 25) AS s;
--> statement-breakpoint
ALTER TABLE "auto_runner_slots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auto_runner_slots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "auto_runner_slots_worker" ON "auto_runner_slots" FOR ALL TO autopilot_worker USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT ON "auto_runner_slots" TO autopilot_worker;--> statement-breakpoint
GRANT UPDATE ("attempt_id", "held_until") ON "auto_runner_slots" TO autopilot_worker;--> statement-breakpoint
COMMENT ON COLUMN "auto_runner_slots"."vendor" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_runner_slots"."slot" IS 'class=S0 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_runner_slots"."attempt_id" IS 'class=S1 flags=';--> statement-breakpoint
COMMENT ON COLUMN "auto_runner_slots"."held_until" IS 'class=S0 flags=';
