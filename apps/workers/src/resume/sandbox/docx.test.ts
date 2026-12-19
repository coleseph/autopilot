import { describe, expect, it } from 'vitest';
import { documentText } from './docx.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const doc = (body: string) =>
  `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`;

describe('documentText (in-house DOCX text, no XML library in the sandbox)', () => {
  it('joins runs, keeps paragraphs, tabs and breaks', () => {
    const xml = doc(
      '<w:p><w:r><w:t>Senior </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Engineer</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Initech</w:t><w:tab/><w:t>2019</w:t><w:br/><w:t>Remote</w:t></w:r></w:p>',
    );
    expect(documentText(xml)).toBe('Senior Engineer\nInitech\t2019\nRemote\n');
  });

  it('decodes the predefined and numeric entities only', () => {
    const xml = doc(
      '<w:p><w:r><w:t>R&amp;D &lt;3 &#8211; &#x2022; &quot;ok&quot; &nbsp;</w:t></w:r></w:p>',
    );
    expect(documentText(xml)).toBe('R&D <3 – • "ok" &nbsp;\n');
  });

  it('leaves out deleted text, field codes and empty runs', () => {
    const xml = doc(
      '<w:p><w:del><w:r><w:delText>old claim</w:delText></w:r></w:del>' +
        '<w:r><w:instrText> HYPERLINK "x" </w:instrText></w:r><w:r><w:t/></w:r><w:r><w:t>kept</w:t></w:r></w:p>',
    );
    expect(documentText(xml)).toBe('kept\n');
  });

  it('is linear on hostile markup (no catastrophic backtracking)', () => {
    const hostile = ['<a'.repeat(200_000), '<w:t>'.repeat(100_000), `<w:t ${'x'.repeat(500_000)}`];
    for (const h of hostile) {
      const t0 = performance.now();
      documentText(doc(h));
      expect(performance.now() - t0).toBeLessThan(1_000);
    }
  });
});
