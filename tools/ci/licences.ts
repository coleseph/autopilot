// Licence allowlist check over `pnpm licenses list --json` output (T-003 design section 8).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Exception {
  package: string;
  version: string;
  licence: string;
  reason: string;
  approvedBy: string;
  expires: string;
}
export interface Allowlist {
  allowed: string[];
  exceptions: Exception[];
}
export interface Pkg {
  name: string;
  version: string;
  license: string;
}

/** Evaluates an SPDX expression: OR passes if any branch passes, AND needs all. No precedence beyond parentheses. */
export function licenceOk(expr: string, allowed: ReadonlySet<string>): boolean {
  const tokens = expr.replace(/[()]/g, ' $& ').split(/\s+/).filter(Boolean);
  let pos = 0;
  const parseOr = (): boolean => {
    let v = parseAnd();
    while (tokens[pos]?.toUpperCase() === 'OR') {
      pos++;
      const r = parseAnd();
      v = v || r;
    }
    return v;
  };
  const parseAnd = (): boolean => {
    let v = parseAtom();
    while (tokens[pos]?.toUpperCase() === 'AND') {
      pos++;
      const r = parseAtom();
      v = v && r;
    }
    return v;
  };
  const parseAtom = (): boolean => {
    const t = tokens[pos++];
    if (t === '(') {
      const v = parseOr();
      pos++; // ')'
      return v;
    }
    return t !== undefined && allowed.has(t);
  };
  return parseOr();
}

export function checkLicences(pkgs: Pkg[], list: Allowlist, now: Date = new Date()): string[] {
  const allowed = new Set(list.allowed);
  const problems: string[] = [];
  for (const p of pkgs) {
    if (licenceOk(p.license, allowed)) continue;
    const ex = list.exceptions.find((e) => e.package === p.name && e.version === p.version);
    if (ex !== undefined && new Date(ex.expires) > now) continue;
    const why = ex !== undefined ? ' (exception expired)' : '';
    problems.push(`${p.name}@${p.version}: licence ${p.license} not allowed${why}`);
  }
  return problems;
}

/** Flattens the grouped JSON that `pnpm licenses list --json` prints: { "MIT": [ {name, versions[]} ] }. */
export function flatten(grouped: Record<string, { name: string; versions: string[] }[]>): Pkg[] {
  return Object.entries(grouped).flatMap(([license, pkgs]) =>
    pkgs.flatMap((p) => p.versions.map((version) => ({ name: p.name, version, license }))),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [licensesJson, allowFile] = process.argv.slice(2);
  if (licensesJson === undefined || allowFile === undefined) {
    console.error('usage: licences.ts <pnpm-licenses.json> <allowlist.json>');
    process.exit(2);
  }
  const grouped = JSON.parse(readFileSync(licensesJson, 'utf8')) as Parameters<typeof flatten>[0];
  const list = JSON.parse(readFileSync(allowFile, 'utf8')) as Allowlist;
  const problems = checkLicences(flatten(grouped), list);
  for (const p of problems) console.error(p);
  if (problems.length > 0) process.exit(1);
  console.log('licences ok');
}
