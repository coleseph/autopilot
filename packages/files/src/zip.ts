/** Minimal zip central-directory inspector for DOCX limits. No decompression happens here. */
import { UploadRejected } from './policy.js';

export interface ZipSummary {
  entries: number;
  unpackedBytes: number;
  names: string[];
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;

export function inspectZip(buf: Uint8Array, maxEntries: number, maxUnpacked: number): ZipSummary {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new UploadRejected('content', 'Not a valid zip container');
  const total = dv.getUint16(eocd + 10, true);
  if (total > maxEntries) throw new UploadRejected('unpacked', 'Too many entries in archive');
  let off = dv.getUint32(eocd + 16, true);
  const names: string[] = [];
  let unpacked = 0;
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || dv.getUint32(off, true) !== CEN) {
      throw new UploadRejected('content', 'Corrupt zip directory');
    }
    unpacked += dv.getUint32(off + 24, true);
    if (unpacked > maxUnpacked)
      throw new UploadRejected('unpacked', 'Archive expands beyond the allowed size');
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const name = Buffer.from(buf.subarray(off + 46, off + 46 + nameLen)).toString('utf8');
    if (name.startsWith('/') || name.split('/').includes('..')) {
      throw new UploadRejected('content', 'Unsafe path in archive');
    }
    names.push(name);
    off += 46 + nameLen + extraLen + commentLen;
  }
  return { entries: total, unpackedBytes: unpacked, names };
}
