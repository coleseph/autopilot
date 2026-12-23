/**
 * Text-based single-column PDF writer (T-402). Letter size, the standard Helvetica fonts (no
 * embedded fonts, images or XObjects), WinAnsi text so every reader and ATS extracts real text.
 * Output is deterministic: no timestamps or random ids, so equal input gives an equal hash.
 */
import type { Block, BlockKind } from './layout.js';
import { RenderRefusedError } from './limits.js';

/** Helvetica advance widths for 32..126 in 1/1000 em. */
const W = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const BOLD_FACTOR = 1.06;

const widthOf = (s: string, size: number, bold: boolean): number => {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 63;
    w += c >= 32 && c <= 126 ? (W[c - 32] ?? 556) : 556;
  }
  return ((w * size) / 1000) * (bold ? BOLD_FACTOR : 1);
};

interface Style {
  size: number;
  bold: boolean;
  before: number;
  indent: number;
  lead: number;
}
const STYLES: Readonly<Record<BlockKind, Style>> = {
  name: { size: 20, bold: true, before: 0, indent: 0, lead: 1.2 },
  contact: { size: 10, bold: false, before: 2, indent: 0, lead: 1.25 },
  heading: { size: 12, bold: true, before: 12, indent: 0, lead: 1.25 },
  role: { size: 11, bold: true, before: 8, indent: 0, lead: 1.25 },
  period: { size: 10, bold: false, before: 0, indent: 0, lead: 1.25 },
  bullet: { size: 10.5, bold: false, before: 2, indent: 14, lead: 1.25 },
  text: { size: 10.5, bold: false, before: 2, indent: 0, lead: 1.3 },
};

const PAGE = { w: 612, h: 792, margin: 54 };

export function wrap(text: string, size: number, bold: boolean, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line === '' ? word : `${line} ${word}`;
    if (line !== '' && widthOf(next, size, bold) > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line !== '') lines.push(line);
  return lines;
}

const escapePdf = (s: string): string =>
  s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** WinAnsi bytes for Latin-1 text; plain() already limited input to this range. */
const latin1 = (s: string): string => Buffer.from(escapePdf(s), 'latin1').toString('latin1');

interface Placed {
  font: 'F1' | 'F2';
  size: number;
  x: number;
  y: number;
  text: string;
}

function paginate(blocks: readonly Block[]): Placed[][] {
  const pages: Placed[][] = [[]];
  let y = PAGE.h - PAGE.margin;
  for (const b of blocks) {
    const st = STYLES[b.kind];
    const text = b.text;
    const x0 = PAGE.margin + st.indent;
    const lines = wrap(text, st.size, st.bold, PAGE.w - PAGE.margin - x0);
    const step = st.size * st.lead;
    // Keep a heading or role with its first content line.
    const need = st.before + step * (b.kind === 'heading' || b.kind === 'role' ? 2 : 1);
    if (y - need < PAGE.margin) {
      pages.push([]);
      y = PAGE.h - PAGE.margin;
    } else y -= st.before;
    lines.forEach((ln, i) => {
      if (y - step < PAGE.margin) {
        pages.push([]);
        y = PAGE.h - PAGE.margin;
      }
      y -= step;
      const page = pages[pages.length - 1];
      if (page === undefined) return;
      if (b.kind === 'bullet' && i === 0) {
        page.push({ font: 'F1', size: st.size, x: PAGE.margin + 2, y, text: '-' });
      }
      page.push({ font: st.bold ? 'F2' : 'F1', size: st.size, x: x0, y, text: ln });
    });
  }
  return pages;
}

export function renderPdf(blocks: readonly Block[], maxPages = Number.POSITIVE_INFINITY): Buffer {
  const pages = paginate(blocks);
  if (pages.length > maxPages) throw new RenderRefusedError('too_many_pages');
  const objs: string[] = [];
  const add = (body: string): number => objs.push(body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // pages, filled below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const items of pages) {
    const stream = items
      .map(
        (p) =>
          `BT /${p.font} ${p.size} Tf ${p.x.toFixed(2)} ${p.y.toFixed(2)} Td (${latin1(p.text)}) Tj ET`,
      )
      .join('\n');
    const content = add(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    const page = add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${content} 0 R >>`,
    );
    kids.push(page);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
