ALTER TABLE "deletion_requests" ADD COLUMN "proof" jsonb;--> statement-breakpoint
ALTER TABLE "deletion_requests" ADD CONSTRAINT "deletion_requests_status_ck" CHECK ("deletion_requests"."status" in ('scheduled', 'cancelled', 'running', 'completed', 'failed'));--> statement-breakpoint
COMMENT ON COLUMN "deletion_requests"."proof" IS 'class=S1 flags=';
