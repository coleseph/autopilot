-- T-846 (W3's condition on #1035): a request whose workflow gave up closes as `failed`, with the
-- person's words cleared, instead of staying `queued` for 30 days. Relaxing a check is an expand
-- step: no older code writes the new value, and a reader that does not know it shows nothing.
ALTER TABLE "intro_requests" DROP CONSTRAINT "intro_requests_status_ck";--> statement-breakpoint
ALTER TABLE "intro_requests" ADD CONSTRAINT "intro_requests_status_ck" CHECK ("intro_requests"."status" in ('queued', 'ready', 'off_length', 'refused', 'failed'));
