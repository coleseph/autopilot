/**
 * E2, control of the domain (T-966 D2, D8, D9): the claim token in a DNS TXT record at
 * `_autopilot-verify.<domain>` or in `https://<domain>/.well-known/autopilot-verify.txt`.
 *
 * We store only sha256(token), so a check never learns the token: it looks for any
 * `autopilot-verify=<token>` in what the domain published and compares the hash with the claim's.
 * The file is fetched with the T-301 safe fetcher, narrowed (D8): https only, a public address that
 * is the address connected to, redirects only to hosts on the claimed domain, at most 2, a body of
 * at most 1 KiB and a 5-second deadline. Nothing the domain answers is stored, only a code.
 */
import { createHash } from 'node:crypto';
import {
  createSafeFetcher,
  FetchPolicyError,
  hostOnDomain,
  nodeHttpsTransport,
  type Fetcher,
  type Resolver,
  type Transport,
} from '@autopilot/sources';

/** What a token looks like: 32 random bytes in unpadded base32 (D9). */
const TOKEN = /autopilot-verify=([A-Z2-7]{52})(?![A-Z2-7])/g;

const TXT_LABEL = '_autopilot-verify';
const WELL_KNOWN_PATH = '/.well-known/autopilot-verify.txt';

/** Why the check passed or failed; the only thing about the answer that is kept. */
type ControlCode =
  'pass' | 'no_record' | 'token_mismatch' | 'bad_status' | 'refused' | 'unreachable';

export interface ControlResult {
  readonly passed: boolean;
  readonly code: ControlCode;
}

export function hashClaimToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Every well-formed token in `text`. */
export function tokensIn(text: string): string[] {
  return Array.from(text.matchAll(TOKEN), (m) => m[1] ?? '');
}

function judge(texts: readonly string[], tokenHashHex: string): ControlResult {
  const tokens = texts.flatMap(tokensIn);
  if (tokens.length === 0) return { passed: false, code: 'no_record' };
  return tokens.some((t) => hashClaimToken(t) === tokenHashHex)
    ? { passed: true, code: 'pass' }
    : { passed: false, code: 'token_mismatch' };
}

/** `dns.promises.resolveTxt` in shape: each record is a list of strings. */
export type ResolveTxt = (name: string) => Promise<string[][]>;

const NO_ANSWER = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN']);

export async function checkDnsControl(
  domain: string,
  tokenHashHex: string,
  resolveTxt: ResolveTxt,
): Promise<ControlResult> {
  try {
    const records = await resolveTxt(`${TXT_LABEL}.${domain}`);
    return judge(
      records.map((chunks) => chunks.join('')),
      tokenHashHex,
    );
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    return { passed: false, code: NO_ANSWER.has(code) ? 'no_record' : 'unreachable' };
  }
}

/** One fetcher per claim, because the hosts it may reach are the claimed domain's. */
export type FileFetcherFor = (domain: string) => Fetcher;

export interface FileFetcherOptions {
  readonly userAgent: string;
  readonly resolve?: Resolver;
  readonly transport?: Transport;
  /** The whole-fetch deadline; 5 seconds unless a test shortens it. */
  readonly timeoutMs?: number;
}

export function fileFetcherFor(options: FileFetcherOptions): FileFetcherFor {
  return (domain) =>
    createSafeFetcher({
      transport: options.transport ?? nodeHttpsTransport(),
      userAgent: options.userAgent,
      ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
      limits: {
        maxBytes: 1024,
        maxWireBytes: 1024,
        timeoutMs: options.timeoutMs ?? 5000,
        maxRedirects: 2,
      },
      allowHost: (host) => hostOnDomain(host, domain),
    });
}

export async function checkFileControl(
  domain: string,
  tokenHashHex: string,
  fetcherFor: FileFetcherFor,
): Promise<ControlResult> {
  try {
    const res = await fetcherFor(domain)({
      url: `https://${domain}${WELL_KNOWN_PATH}`,
      accept: 'text/plain',
    });
    if (res.status !== 200) return { passed: false, code: 'bad_status' };
    return judge([res.body.toString('utf8')], tokenHashHex);
  } catch (err) {
    if (err instanceof FetchPolicyError)
      return { passed: false, code: err.code === 'timeout' ? 'unreachable' : 'refused' };
    return { passed: false, code: 'unreachable' };
  }
}
