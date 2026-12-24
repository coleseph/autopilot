-- T-815: one row per schema object the previous release can depend on: (kind, object, sig).
-- `object` names the thing; `sig` is what must stay compatible. tools/deploy/compat.ts diffs the
-- rows from two migrated databases. Only the public schema and roles named autopilot_* are read.
-- Privileges are listed per column, so a column-level grant (0092) and a table-level one compare
-- the same way; delete and function execute are listed per table and function. Login roles get
-- their privileges by membership in a group role (their memberships are listed), so privileges are
-- read for group roles only, and a privilege granted directly to a login role is a failure of its own.
SELECT 'table' AS kind, c.relname::text AS object,
  c.relkind::text || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text AS sig
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
UNION ALL
SELECT 'column', c.relname || '.' || a.attname,
  format_type(a.atttypid, a.atttypmod)
    || '|' || CASE WHEN a.attnotnull THEN 'notnull' ELSE 'null' END
    || '|' || CASE WHEN a.atthasdef OR a.attidentity <> '' OR a.attgenerated <> '' THEN 'default' ELSE 'nodefault' END
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
UNION ALL
SELECT 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
  pg_get_function_result(p.oid) || '|' || CASE WHEN p.prosecdef THEN 'definer' ELSE 'invoker' END
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
UNION ALL
SELECT 'enum', t.typname || '.' || e.enumlabel, ''
FROM pg_enum e
JOIN pg_type t ON t.oid = e.enumtypid
JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname = 'public'
UNION ALL
SELECT CASE con.contype WHEN 'c' THEN 'check' ELSE 'unique' END,
  c.relname || '.' || con.conname, pg_get_constraintdef(con.oid)
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND con.contype IN ('c', 'u', 'p')
UNION ALL
-- Unique indexes that no constraint owns: an old ON CONFLICT (...) needs one to infer.
SELECT 'unique', c.relname || '.' || ic.relname, pg_get_indexdef(i.indexrelid)
FROM pg_index i
JOIN pg_class ic ON ic.oid = i.indexrelid
JOIN pg_class c ON c.oid = i.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND i.indisunique AND c.relkind IN ('r', 'p')
  AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid)
UNION ALL
SELECT 'trigger', c.relname || '.' || t.tgname,
  t.tgfoid::regproc::text || '|' || t.tgenabled::text || '|' || t.tgtype::text
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND NOT t.tgisinternal
UNION ALL
SELECT 'policy', pl.tablename || '.' || pl.policyname,
  md5(concat_ws('|', pl.cmd, pl.roles::text, pl.qual, pl.with_check))
FROM pg_policies pl
WHERE pl.schemaname = 'public'
UNION ALL
SELECT 'privilege', r.rolname || ' ' || p.priv || ' ' || c.relname || '.' || a.attname, ''
FROM pg_roles r
CROSS JOIN pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('select'), ('insert'), ('update')) AS p(priv)
WHERE r.rolname LIKE 'autopilot\_%' AND NOT r.rolsuper AND NOT r.rolcanlogin
  AND n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
  AND has_column_privilege(r.oid, c.oid, a.attnum, p.priv)
UNION ALL
SELECT 'privilege', r.rolname || ' delete ' || c.relname, ''
FROM pg_roles r
CROSS JOIN pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE r.rolname LIKE 'autopilot\_%' AND NOT r.rolsuper AND NOT r.rolcanlogin
  AND n.nspname = 'public' AND c.relkind IN ('r', 'p')
  AND has_table_privilege(r.oid, c.oid, 'delete')
UNION ALL
SELECT 'privilege', r.rolname || ' execute ' || p.proname, ''
FROM pg_roles r
CROSS JOIN pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE r.rolname LIKE 'autopilot\_%' AND NOT r.rolsuper AND NOT r.rolcanlogin
  AND n.nspname = 'public' AND p.prokind IN ('f', 'p')
  AND has_function_privilege(r.oid, p.oid, 'execute')
UNION ALL
SELECT 'member', m.rolname || ' ' || g.rolname, ''
FROM pg_auth_members am
JOIN pg_roles m ON m.oid = am.member
JOIN pg_roles g ON g.oid = am.roleid
WHERE m.rolname LIKE 'autopilot\_%' AND g.rolname LIKE 'autopilot\_%'
UNION ALL
-- Privileges held directly by a login role. The check does not cover them (a login gets its
-- privileges from its group role), so any row here fails the check.
SELECT 'directgrant', r.rolname || ' ' || lower(a.privilege_type) || ' ' || c.relname, ''
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) a
JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' AND r.rolname LIKE 'autopilot\_%' AND r.rolcanlogin
UNION ALL
SELECT 'directgrant', r.rolname || ' ' || lower(a.privilege_type) || ' ' || c.relname || '.' || att.attname, ''
FROM pg_attribute att
JOIN pg_class c ON c.oid = att.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(att.attacl) a
JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' AND r.rolname LIKE 'autopilot\_%' AND r.rolcanlogin
UNION ALL
SELECT 'directgrant', r.rolname || ' ' || lower(a.privilege_type) || ' ' || p.proname, ''
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(p.proacl) a
JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' AND r.rolname LIKE 'autopilot\_%' AND r.rolcanlogin
