-- Idempotent dev seed. Real schema and migrations arrive with T-101; this only proves extensions load.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
