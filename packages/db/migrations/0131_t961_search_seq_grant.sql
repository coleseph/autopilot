-- T-961 part 3 (docs/design/T-961.md D7): page one of a search reads the newest `job_search_seq`
-- value to fix the cut (`indexed_seq <= as_of`) that keeps paging stable. The app role reads the
-- read model but had no right on its sequence. SELECT lets it read `last_value`; it cannot take
-- values (`nextval` needs USAGE), so only the worker can still allocate them. Expand-only.
GRANT SELECT ON SEQUENCE "job_search_seq" TO autopilot_app;
