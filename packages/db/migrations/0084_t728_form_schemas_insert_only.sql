-- T-728 follow-up: form_schemas rows are insert-only for every role below the owner.
--
-- The approval fingerprint (#500) keys on form_schema_id, so a schema row that could be rewritten
-- or deleted would change what an approval covered. 0002 granted autopilot_worker UPDATE and
-- DELETE, but nothing needs them: recordFormSchema inserts with ON CONFLICT DO NOTHING and the
-- schema is content-addressed (ats, signature, version), so a changed form is a new row. Retention
-- keeps the table (global reference data). Contract-only: the worker keeps SELECT and INSERT.
REVOKE UPDATE, DELETE ON "form_schemas" FROM autopilot_worker;
