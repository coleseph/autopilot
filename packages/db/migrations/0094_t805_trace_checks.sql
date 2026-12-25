-- T-805 part 3b (docs/design/T-805.md section 4): the audit and LLM ledgers can no longer take a
-- made-up trace id. Every writer now stores the 32-hex id of the origin in scope (writeAudit, the
-- auth sink, the staff and system transactions, the gateway ledger). Expand only: NOT VALID, so the
-- existing rows (`wf:` and uuid forms, `outbox`, `scheduler`) are not scanned and the table is not
-- held. NULL stays allowed on the old rows. llm_calls is VALIDATEd in the contract step (CO-29) after
-- a batched backfill sets its legacy non-W3C values to NULL. audit_events is append-only (UPDATE is
-- rejected by trigger), so its check stays NOT VALID for good: new rows are still checked.
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_trace_id_w3c" CHECK ("trace_id" IS NULL OR "trace_id" ~ '^[0-9a-f]{32}$') NOT VALID;
--> statement-breakpoint
ALTER TABLE "llm_calls"
  ADD CONSTRAINT "llm_calls_trace_id_w3c" CHECK ("trace_id" IS NULL OR "trace_id" ~ '^[0-9a-f]{32}$') NOT VALID;
