// Enforces dependency remediation SLAs on an osv-scanner JSON report (T-003 design section 9):
// critical advisories older than 7 days and high older than 30 days fail; newer ones warn.
// ASVS V15.1.1, V15.2.1.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface Vuln {
  id: string;
  published?: string;
  database_specific?: { severity?: string };
}
interface Group {
  ids: string[];
  max_severity?: string;
}
interface Report {
  results?: {
    packages?: {
      package: { name: string; version: string };
      vulnerabilities?: Vuln[];
      groups?: Group[];
    }[];
  }[];
}

export type Severity = 'critical' | 'high' | 'other';
export const SLA_DAYS: Record<Severity, number> = { critical: 7, high: 30, other: Infinity };

export interface Finding {
  id: string;
  pkg: string;
  severity: Severity;
  ageDays: number;
  breach: boolean;
}

function severityOf(v: Vuln, groups: Group[]): Severity {
  const s = v.database_specific?.severity?.toUpperCase();
  if (s === 'CRITICAL') return 'critical';
  if (s === 'HIGH') return 'high';
  const score = Number(groups.find((g) => g.ids.includes(v.id))?.max_severity);
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  return 'other';
}

export function evaluate(report: Report, now: Date = new Date()): Finding[] {
  const out: Finding[] = [];
  for (const r of report.results ?? []) {
    for (const p of r.packages ?? []) {
      for (const v of p.vulnerabilities ?? []) {
        const severity = severityOf(v, p.groups ?? []);
        const published = v.published === undefined ? now : new Date(v.published);
        const ageDays = (now.getTime() - published.getTime()) / 86_400_000;
        out.push({
          id: v.id,
          pkg: `${p.package.name}@${p.package.version}`,
          severity,
          ageDays,
          breach: ageDays > SLA_DAYS[severity],
        });
      }
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (file === undefined) {
    console.error('usage: osv-sla.ts <osv-report.json>');
    process.exit(2);
  }
  const findings = evaluate(JSON.parse(readFileSync(file, 'utf8')) as Report);
  for (const f of findings) {
    const level = f.breach ? 'error' : 'warning';
    console.log(`::${level}::${f.id} ${f.pkg} ${f.severity} (${f.ageDays.toFixed(0)} days old)`);
  }
  if (findings.some((f) => f.breach)) process.exit(1);
}
