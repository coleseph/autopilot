/**
 * Minimal ZIP writer for data exports (T-210 design 2.1): STORE method only (no compression), no
 * ZIP64, UTF-8 names. Deterministic and dependency-free; the archive is encrypted as a whole
 * afterwards, so compression would only add a decompression-bomb surface for the reader.
 */
import { crc32 } from 'node:zlib';

export interface ZipEntry {
  /** Path inside the archive: relative, `/`-separated, no `..` segments. */
  readonly name: string;
  readonly data: Uint8Array;
}

/** ZIP without ZIP64 tops out at 4 GiB and 65,535 entries. */
const MAX_BYTES = 0xffff_fffe;
const MAX_ENTRIES = 0xffff;
const SAFE_NAME = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._\-/]{1,240}$/u;
const UTF8_FLAG = 0x0800;
/** 1980-01-01 00:00 in DOS format: fixed, so the same content gives the same bytes. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipLimitError';
  }
}

export function assertSafeEntryName(name: string): void {
  if (!SAFE_NAME.test(name)) throw new ZipLimitError(`unsafe entry name: ${JSON.stringify(name)}`);
}

function header(size: number): { buf: Buffer; view: DataView } {
  const buf = Buffer.alloc(size);
  return { buf, view: new DataView(buf.buffer, buf.byteOffset, buf.byteLength) };
}

export function buildZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > MAX_ENTRIES) throw new ZipLimitError('too many entries');
  const seen = new Set<string>();
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    assertSafeEntryName(e.name);
    if (seen.has(e.name)) throw new ZipLimitError(`duplicate entry: ${e.name}`);
    seen.add(e.name);
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data) >>> 0;
    const size = e.data.byteLength;

    const local = header(30);
    local.view.setUint32(0, 0x04034b50, true);
    local.view.setUint16(4, 20, true); // version needed
    local.view.setUint16(6, UTF8_FLAG, true);
    local.view.setUint16(8, 0, true); // STORE
    local.view.setUint16(10, DOS_TIME, true);
    local.view.setUint16(12, DOS_DATE, true);
    local.view.setUint32(14, crc, true);
    local.view.setUint32(18, size, true);
    local.view.setUint32(22, size, true);
    local.view.setUint16(26, name.byteLength, true);
    local.view.setUint16(28, 0, true);

    const dir = header(46);
    dir.view.setUint32(0, 0x02014b50, true);
    dir.view.setUint16(4, 20, true); // version made by
    dir.view.setUint16(6, 20, true);
    dir.view.setUint16(8, UTF8_FLAG, true);
    dir.view.setUint16(10, 0, true);
    dir.view.setUint16(12, DOS_TIME, true);
    dir.view.setUint16(14, DOS_DATE, true);
    dir.view.setUint32(16, crc, true);
    dir.view.setUint32(20, size, true);
    dir.view.setUint32(24, size, true);
    dir.view.setUint16(28, name.byteLength, true);
    dir.view.setUint32(42, offset, true);

    parts.push(local.buf, name, Buffer.from(e.data.buffer, e.data.byteOffset, size));
    central.push(dir.buf, name);
    offset += 30 + name.byteLength + size;
    if (offset > MAX_BYTES) throw new ZipLimitError('archive too large');
  }
  const dirSize = central.reduce((n, b) => n + b.byteLength, 0);
  if (offset + dirSize > MAX_BYTES) throw new ZipLimitError('archive too large');
  const end = header(22);
  end.view.setUint32(0, 0x06054b50, true);
  end.view.setUint16(8, entries.length, true);
  end.view.setUint16(10, entries.length, true);
  end.view.setUint32(12, dirSize, true);
  end.view.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...parts, ...central, end.buf]));
}
