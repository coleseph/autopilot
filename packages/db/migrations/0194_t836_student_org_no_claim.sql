-- T-836 part 1c (docs/design/T-835.md 3.2, reviewer condition): a student organisation has no domain
-- claim. A school's affiliation is the only thing that verifies it, and a claim that verified would
-- have set it `verified` with no school. `employer_claim_create` now refuses that kind. The
-- definition is read back from the catalogue, the one check is added, and the migration stops if the
-- anchor is not found (same arguments, owner, pinned settings and grants).
DO $$
DECLARE
  v_def text := pg_get_functiondef('employer_claim_create(text,text,bytea,text)'::regprocedure);
  v_anchor text := '  -- One claim at a time per organisation, so the open-claim cap cannot be raced past.';
BEGIN
  IF position(v_anchor IN v_def) = 0 THEN
    RAISE EXCEPTION 'anchor not found in employer_claim_create';
  END IF;
  EXECUTE replace(v_def, v_anchor,
    '  IF EXISTS (SELECT 1 FROM employer_orgs o WHERE o.id = v_org AND o.kind = ''student_org'') THEN' || chr(10) ||
    '    RAISE EXCEPTION ''a student organisation has no domain claim'' USING ERRCODE = ''insufficient_privilege'';' || chr(10) ||
    '  END IF;' || chr(10) || v_anchor);
END $$;

-- The verifier's status update now reads the kind, so it may read that one column.
GRANT SELECT ("kind") ON "employer_orgs" TO autopilot_verifier;
