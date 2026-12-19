/**
 * The one place discovery code opens a socket (T-301). It makes a single HTTPS
 * request to an address the caller already checked, with no redirects followed
 * and no automatic decompression; the fetcher does both under its own limits.
 */
import { request } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import type { ResolvedAddress } from './net-policy.js';

export interface TransportRequest {
  readonly url: URL;
  /** The checked address to connect to; DNS is not consulted again. */
  readonly address: ResolvedAddress;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

export interface TransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Readable;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

function flatten(headers: NodeJS.Dict<string | string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

/** A lookup that always answers with the pinned address. */
export function pinnedLookup(address: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, [{ address: address.address, family: address.family }]);
    } else {
      callback(null, address.address, address.family);
    }
  };
}

/** Node HTTPS transport pinned to the checked address. `ca` is for tests only. */
export function nodeHttpsTransport(options: { ca?: string | Buffer } = {}): Transport {
  return (req) =>
    new Promise((resolve, reject) => {
      const r = request(
        req.url,
        {
          method: 'GET',
          headers: req.headers,
          lookup: pinnedLookup(req.address),
          servername: req.url.hostname,
          signal: req.signal,
          agent: false,
          ...(options.ca === undefined ? {} : { ca: options.ca }),
        },
        (res) => {
          resolve({ status: res.statusCode ?? 0, headers: flatten(res.headers), body: res });
        },
      );
      r.on('error', reject);
      r.end();
    });
}
