/**
 * The Trivy gate's exceptions (T-702, watchdog review on #473): every entry in .trivyignore.yaml names a
 * finding, says why, and expires. Trivy itself stops honouring an entry after its date, so a lapsed
 * exception fails the gate by itself; this test keeps entries from being added without a reason or a date.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const text = readFileSync(root('.trivyignore.yaml'), 'utf8');
const workflow = readFileSync(root('.github/workflows/images.yml'), 'utf8');

/** The latest an entry may expire. Extending an exception means editing this line in review. */
const LATEST_EXPIRY = '2027-01-07';

// The file is a flat list, one `- id:` block per finding (kept in that shape on purpose).
const entries = text
  .split(/^ {2}- id: /mu)
  .slice(1)
  .map((block) => ({ id: block.split('\n')[0]?.trim() ?? '', block }));

describe('.trivyignore.yaml', () => {
  it('lists findings, and each one has a purl, a statement and an expiry', () => {
    // An empty list is written `[]`, so a list that lost its entries to a typo does not pass.
    expect(text).toMatch(/^vulnerabilities:( \[\]$|\n {2}- id: )/mu);
    expect(entries.length === 0).toBe(/^vulnerabilities: \[\]$/mu.test(text));
    for (const { id, block } of entries) {
      expect(id, 'entry id').toMatch(/^CVE-\d{4}-\d{4,}$/u);
      expect(block, `${id} purls`).toMatch(/^ {4}purls:\n {6}- pkg:deb\/debian\/[a-z0-9.+-]+$/mu);
      expect(block, `${id} statement`).toMatch(/^ {4}statement: [\x27"].{10,}[\x27"]$/mu);
      expect(block, `${id} expired_at`).toMatch(/^ {4}expired_at: \d{4}-\d{2}-\d{2}$/mu);
    }
  });

  it('expires every entry by the latest allowed date, and lists each finding once', () => {
    for (const { id, block } of entries) {
      const date = /^ {4}expired_at: (\d{4}-\d{2}-\d{2})$/mu.exec(block)?.[1] ?? '';
      expect(date <= LATEST_EXPIRY, `${id} expires ${date}`).toBe(true);
    }
    const ids = entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is used by the gate run only, so code scanning still shows every finding', () => {
    const gates = workflow.split('\n').filter((l) => l.includes('--exit-code'));
    expect(gates).toHaveLength(1);
    expect(gates[0]).toContain('--ignorefile .trivyignore.yaml');
    expect(gates[0]).toContain('--exit-code 1');
    const sarif = workflow.split('\n').filter((l) => l.includes('--format sarif'));
    expect(sarif).toHaveLength(1);
    expect(sarif[0]).not.toContain('--ignorefile');
  });
});
