import type { TailoredResume } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { extractDocx } from '../resume/sandbox/docx.js';
import { extractPdf } from '../resume/sandbox/pdf.js';
import { renderResume } from './index.js';

const claim = (text: string) => ({ text, factIds: ['f'] });
const role = (n: number, bullets: number) => ({
  roleId: `r${n}`,
  header: {
    title: `Engineer ${n}`,
    employer: `Company ${n} (R&D)`,
    startDate: '2020-03-01',
    endDate: n === 1 ? null : '2022-11-01',
    isCurrent: n === 1,
  },
  bullets: Array.from({ length: bullets }, (_, i) =>
    claim(
      `Delivered result number ${i} for team ${n}, cutting latency by 40% and "saving" $1,200 (approx.) using TypeScript, Postgres and a lot of other words to force wrapping across lines.`,
    ),
  ),
});
const header = { name: 'Sam Doe', contact: ['sam@example.com', '555-0100'] };
const doc: TailoredResume = {
  summary: claim('Backend engineer \u2014 it\u2019s about shipping.'),
  sections: [role(1, 3), role(2, 2)],
  skills: ['TypeScript', 'Postgres'],
};
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('renderResume', () => {
  const r = renderResume(header, doc);
  it('round-trips PDF text', async () => {
    const { text, pages } = await extractPdf(r.pdf.bytes);
    expect(pages).toBe(1);
    const want = norm(r.text.replace(/^- /gm, ''));
    expect(norm(text.replace(/^- /gm, '').replace(/^-\s/gm, ''))).toBe(want);
  });
  it('round-trips DOCX text', async () => {
    expect(norm(await extractDocx(r.docx.bytes))).toBe(norm(r.text));
  });
  it('has no tables, images or drawings', () => {
    const pdf = r.pdf.bytes.toString('latin1');
    expect(pdf).not.toMatch(/\/Image|\/XObject|\/Subtype \/Form/);
    expect(pdf).toContain('/BaseFont /Helvetica');
    const xml = r.docx.bytes.toString('utf8');
    expect(xml).not.toMatch(/<w:tbl|<w:drawing|<w:pict|<w:txbxContent|<w:cols|w:numPr/);
  });
  it('is deterministic and hashes content', () => {
    const again = renderResume(header, doc);
    expect(again.pdf.sha256).toBe(r.pdf.sha256);
    expect(again.docx.sha256).toBe(r.docx.sha256);
    const other = renderResume({ ...header, name: 'Sam Roe' }, doc);
    expect(other.pdf.sha256).not.toBe(r.pdf.sha256);
    expect(other.docx.sha256).not.toBe(r.docx.sha256);
  });
  it('paginates long resumes and keeps all text', async () => {
    const long = renderResume(header, {
      ...doc,
      sections: [1, 2, 3, 4, 5, 6].map((n) => role(n, 6)),
    });
    const { text, pages } = await extractPdf(long.pdf.bytes);
    expect(pages).toBeGreaterThan(1);
    expect(norm(text.replace(/^-\s/gm, ''))).toBe(norm(long.text.replace(/^- /gm, '')));
  });
  it('folds unsupported characters and escapes PDF specials', async () => {
    const odd = renderResume(
      { name: 'Zo\u00eb (Test) \\ Doe', contact: [] },
      {
        summary: claim('x'.repeat(60) + ' padding to pass the scanned-pdf floor '.repeat(5)),
        sections: [],
        skills: ['C++', '\u4e2d\u6587'],
      },
    );
    const { text } = await extractPdf(odd.pdf.bytes);
    expect(text).toContain('Zo\u00eb (Test) \\ Doe');
    expect(text).toContain('C++, ??');
  });
});
