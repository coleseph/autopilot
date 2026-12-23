/** Magic-byte sniffing. The declared type is never trusted; it must agree with these bytes. */
import { UploadRejected, type PurposePolicy, type SniffedKind, type TypeRule } from './policy.js';
import { inspectZip } from './zip.js';

const ascii = (b: Uint8Array, start: number, len: number) =>
  Buffer.from(b.subarray(start, start + len)).toString('latin1');

const ACTIVE_TEXT = /^\s*(<\?xml|<!doctype|<html|<svg|<script|<\w+[\s>])/i;

function sniffText(buf: Uint8Array): boolean {
  if (buf.includes(0)) return false;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return false;
  }
  return !ACTIVE_TEXT.test(text.slice(0, 2048));
}

export function sniff(buf: Uint8Array): SniffedKind | 'markup' | 'zip' | 'unknown' {
  if (ascii(buf, 0, 5) === '%PDF-') return 'pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 3 || buf[2] === 5)) return 'zip';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (ascii(buf, 0, 4) === 'OggS') return 'ogg';
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WAVE') return 'wav';
  if (ascii(buf, 0, 3) === 'ID3' || (buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0))
    return 'mp3';
  if (ascii(buf, 4, 4) === 'ftyp') return 'mp4';
  const head = Buffer.from(buf.subarray(0, 2048)).toString('utf8');
  if (ACTIVE_TEXT.test(head)) return 'markup';
  return sniffText(buf) ? 'text' : 'unknown';
}

/** Throws UploadRejected unless the bytes are exactly the kind the declared rule promised. */
export function verifyContent(buf: Uint8Array, rule: TypeRule, policy: PurposePolicy): void {
  if (buf.length > policy.maxBytes) throw new UploadRejected('size', 'File too large');
  const kind = sniff(buf);
  if (kind === 'markup')
    throw new UploadRejected('content', 'HTML, SVG and XML uploads are not accepted');
  const expected = rule.kind === 'docx' ? 'zip' : rule.kind;
  if (kind !== expected)
    throw new UploadRejected('content', 'File content does not match its declared type');
  if (rule.kind === 'docx') {
    const zip = inspectZip(buf, policy.maxEntries, policy.maxUnpackedBytes);
    if (!zip.names.includes('[Content_Types].xml') || !zip.names.includes('word/document.xml')) {
      throw new UploadRejected('content', 'Not a Word document');
    }
    if (zip.names.some((n) => /vbaProject\.bin$/i.test(n))) {
      throw new UploadRejected('content', 'Macro-enabled documents are not accepted');
    }
  }
}
