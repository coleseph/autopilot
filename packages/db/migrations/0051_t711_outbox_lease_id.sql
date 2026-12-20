-- T-711 part 2: a fencing token per claim. Each claim sets a fresh lease_id; extending, releasing
-- and settling a row match it, so a worker whose lease ran out (another worker re-claimed the row)
-- can no longer touch the row. The attempts count cannot serve as the token because a release
-- hands the attempt back (ABA). Expand-only: nullable, no default; NULL means not claimed.
ALTER TABLE "outbox" ADD COLUMN "lease_id" uuid;
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."lease_id" IS 'class=S0 flags=';
