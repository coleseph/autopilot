-- T-844: a person may type in a project of their own. `experience_items.kind` gains `project`, so a
-- project is never stored as a job. Expand only: the CHECK is replaced by a looser one, added NOT
-- VALID and then validated, so the table is not locked for a scan.
ALTER TABLE experience_items DROP CONSTRAINT experience_items_kind_ck;
--> statement-breakpoint
ALTER TABLE experience_items ADD CONSTRAINT experience_items_kind_ck
  CHECK (kind IN ('role', 'education', 'volunteer', 'project')) NOT VALID;
--> statement-breakpoint
ALTER TABLE experience_items VALIDATE CONSTRAINT experience_items_kind_ck;
