/**
 * Upload content rules (T-109, T-716): the checks the worker runs on every upload, exercised on
 * their own. The type, size, zip-bomb, macro and markup cases moved here from the API when the scan
 * left the request path.
 */
import { describe, expect, it } from 'vitest';
import { extensionOf, UPLOAD_POLICY, UploadRejected, verifyContent } from './index.js';

/** Minimal zip writer (stored entries). `declaredSize` lets tests forge a zip bomb central directory. */
function makeZip(entries: { name: string; data?: string; declaredSize?: number }[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data ?? '');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(e.declaredSize ?? data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

const docx = (extra: { name: string; data?: string; declaredSize?: number }[] = []) =>
  makeZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'word/document.xml', data: '<w:document/>' },
    ...extra,
  ]);

const pdf = () => new Uint8Array(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'));
const text = (s: string) => new Uint8Array(Buffer.from(s));

/** Runs the same lookup the worker does: extension rule, then the content check. */
function check(purpose: keyof typeof UPLOAD_POLICY, filename: string, bytes: Uint8Array): void {
  const policy = UPLOAD_POLICY[purpose];
  const rule = policy.types.find((t) => t.extensions.includes(extensionOf(filename)));
  if (!rule) throw new UploadRejected('type', 'File type not allowed for this purpose');
  verifyContent(bytes, rule, policy);
}
function rejects(purpose: keyof typeof UPLOAD_POLICY, filename: string, bytes: Uint8Array): void {
  expect(() => {
    check(purpose, filename, bytes);
  }).toThrow(UploadRejected);
}

describe('upload content rules', () => {
  it('accepts a PDF, a plain text sample and a WebM header', () => {
    check('resume', 'cv.pdf', pdf());
    check('writing_sample', 'sample.txt', text('I led a team of five.\n'));
    check('audio', 'a.webm', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]));
  });

  it('rejects a file whose bytes do not match its extension (AC 2)', () => {
    rejects('resume', 'cv.pdf', text('MZ\x90\x00 not a pdf'));
    rejects('audio', 'a.webm', pdf());
  });

  it('rejects an extension the purpose does not allow', () => {
    rejects('resume', 'cv.exe', pdf());
    rejects('resume', 'cv.svg', text('<svg/>'));
  });

  it('rejects SVG or HTML bytes hidden behind a text extension', () => {
    for (const body of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<!DOCTYPE html><html></html>',
      '  <html>x</html>',
    ])
      rejects('writing_sample', 'notes.txt', text(body));
  });

  it('DOCX: a valid one passes; zip bomb, too many entries, macros and a missing body fail', () => {
    check('resume', 'cv.docx', docx());
    rejects('resume', 'cv.docx', docx([{ name: 'word/big.xml', declaredSize: 2 * 1024 ** 3 }]));
    rejects(
      'resume',
      'cv.docx',
      makeZip(Array.from({ length: 600 }, (_, i) => ({ name: `f${i}.xml` }))),
    );
    rejects('resume', 'cv.docx', docx([{ name: 'word/vbaProject.bin', data: 'x' }]));
    rejects('resume', 'cv.docx', makeZip([{ name: 'other.txt', data: 'x' }]));
  });

  it('rejects a file over the purpose cap', () => {
    rejects('resume', 'cv.pdf', new Uint8Array(UPLOAD_POLICY.resume.maxBytes + 1).fill(0x25));
  });
});
