-- T-604 contract step for contacts (expand/contract; follows 0028). The CHECK was added NOT VALID
-- because the hash key lives in Secrets Manager and SQL cannot compute it. Every row written since
-- 0028 goes through packages/db/src/contacts.ts, which sets email and email_hash together, and the
-- table held no rows before T-604, so validation can only fail on a row that bypassed that code.
-- Retention "1 year after last use" runs on updated_at: markContactUsed sets last_used_at, and the
-- contacts_set_updated_at trigger moves updated_at with it, so no policy change is needed.
ALTER TABLE "contacts" VALIDATE CONSTRAINT "contacts_email_hash_ck";
