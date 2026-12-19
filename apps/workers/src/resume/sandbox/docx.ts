/**
 * DOCX checks and extraction (docs/design/T-203.md section 4.3, TM-FIL-01). The zip is re-checked
 * against T-109's caps, and every XML part is inflated with a hard output cap and rejected if it
 * declares a DOCTYPE or ENTITY (no XXE, no billion laughs) before mammoth sees the file.
 */
import { inflateRawSync } from 'node:zlib';
import mammoth from 'mammoth';
import { EXTRACT_LIMITS, ExtractError } from './result.js';

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

function centralDirectory(buf: Buffer): Entry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ExtractError('unsupported_file');
  const total = buf.readUInt16LE(eocd + 10);
  if (total > EXTRACT_LIMITS.maxZipEntries) throw new ExtractError('extraction_failed');
  let off = buf.readUInt32LE(eocd + 16);
  const entries: Entry[] = [];
  let unpacked = 0;
  for (let n = 0; n < total; n += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== CEN)
      throw new ExtractError('extraction_failed');
    const nameLen = buf.readUInt16LE(off + 28);
    const entry: Entry = {
      method: buf.readUInt16LE(off + 10),
      compressedSize: buf.readUInt32LE(off + 20),
      size: buf.readUInt32LE(off + 24),
      localOffset: buf.readUInt32LE(off + 42),
      name: buf.subarray(off + 46, off + 46 + nameLen).toString('utf8'),
    };
    unpacked += entry.size;
    if (unpacked > EXTRACT_LIMITS.maxUnpackedBytes) throw new ExtractError('extraction_failed');
    entries.push(entry);
    off += 46 + nameLen + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
  }
  return entries;
}

function entryBytes(buf: Buffer, e: Entry): Buffer {
  const at = e.localOffset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== LOC)
    throw new ExtractError('extraction_failed');
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new ExtractError('extraction_failed');
  try {
    // The declared size can lie; the cap is on what inflation actually produces.
    return inflateRawSync(data, { maxOutputLength: EXTRACT_LIMITS.maxXmlPartBytes });
  } catch {
    throw new ExtractError('extraction_failed');
  }
}

const DECLARATION = /<!\s*(?:DOCTYPE|ENTITY)/iu;

/** Throws unless the archive is a DOCX within caps whose XML parts declare no DTD or entities. */
export function checkDocx(buf: Buffer): void {
  const entries = centralDirectory(buf);
  if (!entries.some((e) => e.name === 'word/document.xml'))
    throw new ExtractError('unsupported_file');
  for (const e of entries) {
    if (!/\.(?:xml|rels)$/iu.test(e.name)) continue;
    const xml = entryBytes(buf, e);
    // UTF-16 parts: scan both the raw bytes as latin1 and a UTF-16 decode.
    const text = xml.toString('latin1') + xml.toString('utf16le');
    if (DECLARATION.test(text)) throw new ExtractError('xml_entity_rejected');
  }
}

export async function extractDocx(buf: Buffer): Promise<string> {
  checkDocx(buf);
  try {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return value;
  } catch {
    throw new ExtractError('extraction_failed');
  }
}
