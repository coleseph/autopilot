-- T-711 part 1: the last delivery failure's error code on each outbox row, so a dead row says why.
-- A short code only (AppError code, SQLSTATE or error class name), never a message: the check keeps
-- it to a token. Expand-only: nullable, no default.
ALTER TABLE "outbox" ADD COLUMN "last_error_code" text;
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_last_error_code_token"
  CHECK ("last_error_code" IS NULL OR "last_error_code" ~ '^[A-Za-z0-9_.:-]{1,64}$');
--> statement-breakpoint
COMMENT ON COLUMN "outbox"."last_error_code" IS 'class=S0 flags=';
