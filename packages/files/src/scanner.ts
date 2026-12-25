/** Malware scanning port, an EICAR-only dev scanner and a ClamAV (clamd INSTREAM) adapter. */
import { currentDeployment, type Deployment } from '@autopilot/ats-core';
import net from 'node:net';

export interface ScanResult {
  clean: boolean;
  signature?: string;
  engineVersion: string;
}
export interface Scanner {
  scan(bytes: Uint8Array): Promise<ScanResult>;
  /**
   * Scans an object as it streams, so memory is bounded by the chunk size and never the file size
   * (T-716). The whole stream must be consumed: a stream that ends early or errors rejects, and the
   * file is never treated as clean.
   */
  scanStream(chunks: AsyncIterable<Uint8Array>): Promise<ScanResult>;
  /**
   * The engine's signature database date, from clamd `VERSION` (T-718). Null when the engine does
   * not report one. Rejects when the engine cannot be reached.
   */
  signaturesAt?(): Promise<Date | null>;
}

/**
 * Parses a clamd `VERSION` reply, `ClamAV <engine>/<db version>/<db build time>`, into the build
 * time of the signature database. Null for any other shape, so a changed reply never reads as fresh.
 */
export function parseClamdVersion(reply: string): Date | null {
  const m =
    /^ClamAV [^/\s]{1,40}\/\d{1,10}\/([A-Za-z]{3} [A-Za-z]{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/.exec(
      reply.trim(),
    );
  if (m?.[1] === undefined) return null;
  const at = Date.parse(`${m[1]} UTC`);
  return Number.isNaN(at) ? null : new Date(at);
}

const toBytes = (b: Uint8Array): Buffer => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

/** Standard EICAR test string; harmless, recognised by every engine. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/**
 * Dev/test scanner: reports every file without the EICAR string as clean, so it must never run in prod.
 * Creation throws when the deployment resolves to prod (T-008 signals); production wires `clamdScanner`.
 */
export function createEicarScanner(deployment: Deployment = currentDeployment()): Scanner {
  if (deployment.isProd) throw new Error('The EICAR-only scanner cannot be used in production');
  const result = (found: boolean): ScanResult => ({
    clean: !found,
    ...(found ? { signature: 'Eicar-Test-Signature' } : {}),
    engineVersion: 'eicar-only',
  });
  return {
    scan(bytes) {
      return Promise.resolve(result(Buffer.from(bytes).includes(EICAR)));
    },
    async scanStream(chunks) {
      // Keep the last EICAR.length - 1 bytes, so a signature split across two chunks is still found.
      const keep = EICAR.length - 1;
      let tail: Buffer = Buffer.alloc(0);
      for await (const chunk of chunks) {
        const window: Buffer = Buffer.concat([tail, toBytes(chunk)]);
        if (window.includes(EICAR)) return result(true);
        tail = window.subarray(Math.max(0, window.length - keep));
      }
      return result(false);
    },
  };
}

export interface ClamdOptions {
  host: string;
  port: number;
  timeoutMs?: number;
}

/** The most a clamd `VERSION` reply may be: it is one line of about 60 bytes. */
export const CLAMD_VERSION_MAX_BYTES = 1024;

const FRAME_CHUNK = 64 * 1024;

/** What clamd said about a stream: infected, clean, or null when the reply is not one of those. */
function parseClamdReply(raw: string): ScanResult | null {
  const text = raw.replace(/\0/g, '').trim();
  const m = /^stream: (.+) FOUND$/.exec(text);
  if (m) return { clean: false, signature: m[1] ?? 'unknown', engineVersion: 'clamd' };
  if (text === 'stream: OK') return { clean: true, engineVersion: 'clamd' };
  return null;
}

/** INSTREAM frames: a 4-byte big-endian length, then at most 64 KiB of the bytes. */
async function* frames(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  for await (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += FRAME_CHUNK) {
      const part = toBytes(chunk.subarray(i, i + FRAME_CHUNK));
      const len = Buffer.alloc(4);
      len.writeUInt32BE(part.length);
      yield len;
      yield part;
    }
  }
}

/** Resolves once the socket accepted the bytes; waits for `drain` when its buffer is full. */
const writeTo = (socket: net.Socket, b: Buffer) =>
  new Promise<void>((ok, bad) => {
    if (socket.write(b)) ok();
    else socket.once('drain', ok).once('error', bad);
  });

/** One short command on its own connection; clamd closes it after the reply. */
function clamdVersion(opts: ClamdOptions): Promise<Date | null> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: opts.host, port: opts.port });
    const reply: Buffer[] = [];
    socket.setTimeout(opts.timeoutMs ?? 30_000, () => {
      socket.destroy(new Error('clamd timeout'));
    });
    socket.on('error', reject);
    let size = 0;
    socket.on('data', (d: Buffer) => {
      size += d.length;
      // A VERSION reply is one short line; a peer that sends more is not clamd.
      if (size > CLAMD_VERSION_MAX_BYTES) {
        socket.destroy(new Error('clamd VERSION reply too long'));
        return;
      }
      reply.push(d);
    });
    socket.on('connect', () => {
      socket.write('zVERSION\0');
    });
    socket.on('close', () => {
      resolve(parseClamdVersion(Buffer.concat(reply).toString('utf8').replace(/\0/g, '')));
    });
  });
}

/** clamd INSTREAM protocol. Fails closed: any error rejects, and the file stays pending. */
export function clamdScanner(opts: ClamdOptions): Scanner {
  const CHUNK = 64 * 1024;

  async function* parts(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
    for (let i = 0; i < bytes.length; i += CHUNK) yield bytes.subarray(i, i + CHUNK);
    await Promise.resolve();
  }

  /** Frames are length-prefixed (4 bytes, big endian); a zero-length frame ends the stream. */
  function scanStream(chunks: AsyncIterable<Uint8Array>): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: opts.host, port: opts.port });
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(err instanceof Error ? err : new Error('clamd scan failed'));
      };
      socket.setTimeout(opts.timeoutMs ?? 30_000, () => {
        fail(new Error('clamd timeout'));
      });
      const reply: Buffer[] = [];
      socket.on('error', fail);
      socket.on('data', (d: Buffer) => {
        reply.push(d);
      });
      socket.on('close', () => {
        if (settled) return;
        settled = true;
        const verdict = parseClamdReply(Buffer.concat(reply).toString('utf8'));
        if (verdict === null) reject(new Error('clamd returned an unexpected reply'));
        else resolve(verdict);
      });
      async function pump(): Promise<void> {
        await writeTo(socket, Buffer.from('zINSTREAM\0'));
        for await (const frame of frames(chunks)) await writeTo(socket, frame);
        await writeTo(socket, Buffer.alloc(4));
      }
      socket.on('connect', () => {
        pump().catch(fail);
      });
    });
  }

  return {
    scan: (bytes) => scanStream(parts(bytes)),
    scanStream,
    signaturesAt: () => clamdVersion(opts),
  };
}
