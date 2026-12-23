/**
 * Single-column DOCX writer (T-402): paragraphs and runs only, no tables, drawings, text boxes,
 * headers or footers. The zip is written "stored" with fixed timestamps, so output is deterministic.
 */
import { crc32 } from 'node:zlib';
import type { Block, BlockKind } from './layout.js';

const xmlEsc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface P {
  size: number; // half-points
  bold: boolean;
  before: number; // twips
  indent: number;
}
const STYLE: Readonly<Record<BlockKind, P>> = {
  name: { size: 40, bold: true, before: 0, indent: 0 },
  contact: { size: 20, bold: false, before: 40, indent: 0 },
  heading: { size: 24, bold: true, before: 240, indent: 0 },
  role: { size: 22, bold: true, before: 160, indent: 0 },
  period: { size: 20, bold: false, before: 0, indent: 0 },
  bullet: { size: 21, bold: false, before: 40, indent: 280 },
  text: { size: 21, bold: false, before: 40, indent: 0 },
};

function paragraph(b: Block): string {
  const s = STYLE[b.kind];
  const text = b.kind === 'bullet' ? `- ${b.text}` : b.text;
  const hanging = b.kind === 'bullet' ? ` w:hanging="280"` : '';
  return (
    `<w:p><w:pPr><w:spacing w:before="${s.before}" w:after="0"/>` +
    `<w:ind w:left="${s.indent}"${hanging}/></w:pPr>` +
    `<w:r><w:rPr>${s.bold ? '<w:b/>' : ''}<w:sz w:val="${s.size}"/></w:rPr>` +
    `<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`
  );
}

const NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const documentXml = (blocks: readonly Block[]): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS}"><w:body>` +
  blocks.map(paragraph).join('') +
  `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`;

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';

/** Zip with "stored" entries and the fixed DOS date 1980-01-01. */
export function zipStored(files: readonly { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, f.data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(f.data.length, 20);
    cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export function renderDocx(blocks: readonly Block[]): Buffer {
  return zipStored([
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES) },
    { name: '_rels/.rels', data: Buffer.from(RELS) },
    { name: 'word/document.xml', data: Buffer.from(documentXml(blocks)) },
  ]);
}
