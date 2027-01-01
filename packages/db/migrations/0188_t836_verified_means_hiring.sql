-- T-836 part 1c (docs/design/T-835.md 3.4, reviewer condition a): a student organisation becomes
-- `verified` through a school's affiliation. That word must never open what `verified` opens for an
-- employer. Every definer that trusts the verification status now also requires kind = 'employer',
-- so the refusal holds in the database whatever a route lets through. Same arguments, same owner,
-- same pinned settings and grants: each definition is read back from the catalogue, the one check is
-- narrowed, and the migration stops if the check was not found.
DO $$
DECLARE
  v_fn text;
  v_old text;
  v_new text;
  v_def text;
BEGIN
  FOR v_fn, v_old, v_new IN VALUES
    ('employer_search_cards(bytea,jsonb,integer,text)',
     'FROM employer_orgs WHERE id = v_org AND verification_status = ''verified''',
     'FROM employer_orgs WHERE id = v_org AND kind = ''employer'' AND verification_status = ''verified'''),
    ('employer_publish_job(uuid,jsonb,text,text,boolean,text)',
     'FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM ''verified''',
     'FROM employer_orgs o WHERE o.id = v_org AND o.kind = ''employer'') IS DISTINCT FROM ''verified'''),
    ('employer_reopen_job(uuid,timestamptz,text)',
     'FROM employer_orgs o WHERE o.id = v_org) IS DISTINCT FROM ''verified''',
     'FROM employer_orgs o WHERE o.id = v_org AND o.kind = ''employer'') IS DISTINCT FROM ''verified''')
  LOOP
    v_def := pg_get_functiondef(v_fn::regprocedure);
    IF position(v_old IN v_def) = 0 THEN
      RAISE EXCEPTION 'verification check not found in %', v_fn;
    END IF;
    EXECUTE replace(v_def, v_old, v_new);
  END LOOP;
END $$;
