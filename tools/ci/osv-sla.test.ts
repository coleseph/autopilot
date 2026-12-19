import { describe, expect, it } from 'vitest';
import { evaluate } from './osv-sla.ts';

const NOW = new Date('2026-12-19T00:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const report = (severity: string, published: string) => ({
  results: [
    {
      packages: [
        {
          package: { name: 'x', version: '1.0.0' },
          vulnerabilities: [{ id: 'GHSA-1', published, database_specific: { severity } }],
        },
      ],
    },
  ],
});

describe('osv-sla', () => {
  it('fails a critical 8 days old', () => {
    expect(evaluate(report('CRITICAL', daysAgo(8)), NOW)[0]?.breach).toBe(true);
  });
  it('warns on a critical 2 days old', () => {
    expect(evaluate(report('CRITICAL', daysAgo(2)), NOW)[0]?.breach).toBe(false);
  });
  it('fails a high 31 days old', () => {
    expect(evaluate(report('HIGH', daysAgo(31)), NOW)[0]?.breach).toBe(true);
  });
  it('does not fail a high 20 days old', () => {
    expect(evaluate(report('HIGH', daysAgo(20)), NOW)[0]?.breach).toBe(false);
  });
  it('never fails moderate advisories', () => {
    expect(evaluate(report('MODERATE', daysAgo(400)), NOW)[0]?.breach).toBe(false);
  });
  it('falls back to the CVSS score from groups', () => {
    const r = report('', daysAgo(40));
    const pkg = r.results[0]?.packages[0];
    if (pkg !== undefined)
      Object.assign(pkg, { groups: [{ ids: ['GHSA-1'], max_severity: '9.8' }] });
    expect(evaluate(r, NOW)[0]?.severity).toBe('critical');
  });
});
