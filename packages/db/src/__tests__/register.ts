/** Loads the T-005 classification register (Python) as JSON for contract tests. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface RegisterColumn {
  name: string;
  cls: 'S0' | 'S1' | 'S2' | 'S3';
  flags: string;
}
export interface RegisterTable {
  name: string;
  owner: 'user' | 'global' | 'system';
  rls: boolean;
  /** False keeps the whole table away from the analytics role. */
  analytics: boolean;
  cols: RegisterColumn[];
}

/** Engine-owned tables that are classified but not part of the Drizzle schema. */
export const NOT_IN_DRIZZLE = new Set(['dbos_workflow_state']);

/**
 * Views: classified and checked in the database like a table, but not modelled in Drizzle
 * (`start_role_cards`, T-865, and the three public page views, T-964: their migrations create them).
 */
export const VIEWS = new Set([
  'start_role_cards',
  'public_role_pages',
  'public_company_pages',
  'public_company_roles',
]);

/** Tables whose UPDATE/DELETE the database rejects (TM-DB-02). */
export const APPEND_ONLY = [
  'application_events',
  'audit_events',
  'consents',
  'application_snapshots',
];

const registerDir = fileURLToPath(new URL('../../../../docs/security/register', import.meta.url));

export function loadRegister(): RegisterTable[] {
  const script = [
    'import json, sys',
    'sys.dont_write_bytecode = True',
    `sys.path.insert(0, ${JSON.stringify(registerDir)})`,
    'import classification as c',
    'print(json.dumps([{k: t[k] for k in ("name", "owner", "rls", "analytics", "cols")} for t in c.T]))',
  ].join('\n');
  const out = execFileSync('python3', ['-I', '-c', script], { encoding: 'utf8' });
  return JSON.parse(out) as RegisterTable[];
}

/** Analytics reads only S0/S1 columns that are not encrypted, hashed or free text (flag F), on tables that allow it. */
export function analyticsMayRead(table: RegisterTable, col: RegisterColumn): boolean {
  if (!table.analytics || table.owner === 'system') return false;
  return (col.cls === 'S0' || col.cls === 'S1') && !/[EKHF]/.test(col.flags);
}
