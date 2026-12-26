/**
 * E2: does the domain publish the claim's token (T-966 D2, D8, D9)? The worker never sees the
 * token, only its sha256: it reads what the domain publishes, hashes it, and compares in constant
 * time. DNS goes through the same public resolver as the file fetch; the fetch is the SSRF-safe
 * fetcher narrowed to the claimed domain, https only, two redirects, 1 KiB, 5 s, no cookies.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { tokenFromLine } from '@autopilot/core';
import {
  createSafeFetcher,
  FetchPolicyError,
  nodeHttpsTransport,
  type Fetcher,
  type Resolver,
  type Transport,
} from '@autopilot/sources';

const VERIFY_LABEL = '_autopilot-verify';
const VERIFY_PATH = '/.well-known/autopilot-verify.txt';
const CONTROL_MAX_BYTES = 1024;

/** `pass`, `fail` (the proof is absent or wrong), or `unavailable` (a timeout or resolver error). */
export type ControlResult = 'pass' | 'fail' | 'unavailable';

/** TXT lookup through the public resolver; each record is its strings joined. */
export type TxtResolver = (name: string) => Promise<readonly string[]>;

export interface ControlFetcherOptions {
  readonly userAgent: string;
  readonly transport?: Transport;
  readonly resolve?: Resolver;
}

/** The fetcher for one claimed domain: the domain and its subdomains only, on every hop. */
export function createControlFetcher(domain: string, options: ControlFetcherOptions): Fetcher {
  return createSafeFetcher({
    transport: options.transport ?? nodeHttpsTransport(),
    userAgent: options.userAgent,
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    allowHost: (host) => host === domain || host.endsWith(`.${domain}`),
    limits: {
      maxBytes: CONTROL_MAX_BYTES,
      maxWireBytes: CONTROL_MAX_BYTES,
      timeoutMs: 5_000,
      maxRedirects: 2,
    },
  });
}

function matches(text: string, tokenHash: Buffer): boolean {
  for (const line of text.split(/\r?\n/u)) {
    const token = tokenFromLine(line);
    if (token === null) continue;
    const digest = createHash('sha256').update(token, 'utf8').digest();
    if (digest.length === tokenHash.length && timingSafeEqual(digest, tokenHash)) return true;
  }
  return false;
}

const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN']);

export async function checkDns(
  domain: string,
  tokenHash: Buffer,
  txt: TxtResolver,
): Promise<ControlResult> {
  try {
    const records = await txt(`${VERIFY_LABEL}.${domain}`);
    return records.some((r) => matches(r, tokenHash)) ? 'pass' : 'fail';
  } catch (err) {
    return NO_RECORD.has((err as { code?: string }).code ?? '') ? 'fail' : 'unavailable';
  }
}

export async function checkFile(
  domain: string,
  tokenHash: Buffer,
  fetcher: Fetcher,
  signal?: AbortSignal,
): Promise<ControlResult> {
  try {
    const res = await fetcher(
      { url: `https://${domain}${VERIFY_PATH}`, accept: 'text/plain' },
      signal,
    );
    if (res.status !== 200) return 'fail';
    return matches(res.body.toString('utf8'), tokenHash) ? 'pass' : 'fail';
  } catch (err) {
    // A refused address, an off-domain redirect or an oversize body is a failed proof; only a
    // timeout or a network error says nothing about the domain.
    if (err instanceof FetchPolicyError) return err.code === 'timeout' ? 'unavailable' : 'fail';
    return 'unavailable';
  }
}
