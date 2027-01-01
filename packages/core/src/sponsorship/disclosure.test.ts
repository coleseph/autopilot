/** T-855 AC 1 (import fixture): what counts, what does not, and what each signal shows. */
import { describe, expect, it } from 'vitest';
import { LCA_SAMPLE } from './fixtures/lca-sample.js';
import {
  aggregateDisclosure,
  parseCsv,
  readDisclosureCsv,
  type DisclosureSource,
} from './disclosure.js';

const SOURCE: DisclosureSource = {
  year: 2024,
  fileName: 'LCA_Disclosure_Data_FY2024_Q4.xlsx',
  fileUrl: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
};
const csv = LCA_SAMPLE;

describe('T-855 AC 1: the import of the Labor Department disclosure file', () => {
  const signals = aggregateDisclosure(readDisclosureCsv(csv), SOURCE);
  const by = (id: string) => signals.find((s) => s.id === id);

  it('counts only certified H-1B and the like, and folds spellings of one name together', () => {
    const h = by('harbor robotics|CA');
    expect(h?.certified).toBe(3);
    expect(h?.kinds).toEqual([
      { group: '15', label: 'Computer and math', count: 2 },
      { group: '17', label: 'Architecture and engineering', count: 1 },
    ]);
    expect([
      'Harbor Robotics, Inc.',
      'HARBOR ROBOTICS INC',
      'Harbor Robotics Incorporated',
    ]).toContain(h?.name);
  });

  it('gives each signal its source, year and file link', () => {
    for (const s of signals) {
      expect(s).toMatchObject({ year: 2024, fileName: SOURCE.fileName, fileUrl: SOURCE.fileUrl });
    }
    expect(by('quiet pine foods|OR')?.certified).toBe(1);
    expect(by('lumen group|NY')?.certified).toBe(1);
  });

  it('keeps one name in two states as two employers', () => {
    expect(by('northwind data|WA')?.certified).toBe(1);
    expect(by('northwind data|TX')?.certified).toBe(1);
  });

  it('reads quoted fields and refuses a file whose columns changed', () => {
    expect(parseCsv('a,"b,""c""",d\n1,2,3\n')).toEqual([
      ['a', 'b,"c"', 'd'],
      ['1', '2', '3'],
    ]);
    expect(() => readDisclosureCsv('EMPLOYER_NAME,CASE_STATUS\nx,y\n')).toThrow(/VISA_CLASS/);
  });
});
