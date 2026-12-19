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
  cols: RegisterColumn[];
}

/** Engine-owned tables that are classified but not part of the Drizzle schema. */
export const NOT_IN_DRIZZLE = new Set(['dbos_workflow_state']);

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
    'print(json.dumps([{k: t[k] for k in ("name", "owner", "rls", "cols")} for t in c.T]))',
  ].join('\n');
  const out = execFileSync('python3', ['-I', '-c', script], { encoding: 'utf8' });
  return JSON.parse(out) as RegisterTable[];
}

/** Columns the analytics role must never read. */
export function isHiddenFromAnalytics(col: RegisterColumn): boolean {
  return col.cls === 'S3' || /[EKH]/.test(col.flags);
}
