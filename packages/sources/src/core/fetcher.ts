/**
 * SSRF-safe fetcher for discovery (T-301 S1/S2, TM-DSC-01, TM-DSC-03, AB-04).
 *
 * - URL policy and DNS answers checked before every hop (net-policy.ts); the
 *   transport connects only to the checked address.
 * - Redirects are followed by hand, at most 3, each hop checked again.
 * - One deadline covers the whole fetch including redirects.
 * - Size caps on wire bytes and on decoded bytes, enforced while streaming, so a
 *   decompression bomb stops at the cap instead of filling memory.
 * - Conditional requests (ETag / If-Modified-Since); 304 returns no body.
 * - An honest User-Agent naming a contact page (TM-DSC-04).
 */
import { lookup } from 'node:dns/promises';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import {
  assertFetchableUrl,
  FetchPolicyError,
  resolvePublic,
  type ResolvedAddress,
  type Resolver,
} from './net-policy.js';
import type { Transport } from './transport.js';

export interface FetchLimits {
  /** Max decoded body bytes. */
  readonly maxBytes: number;
  /** Max bytes on the wire (before decompression). */
  readonly maxWireBytes: number;
  /** T-825: the decoded limit of a streamed list; STREAMED_LIST_MAX_BYTES when not given. */
  readonly streamedMaxBytes?: number | undefined;
  /** Deadline for the whole fetch, redirects included. */
  readonly timeoutMs: number;
  readonly maxRedirects: number;
}

export const DEFAULT_LIMITS: FetchLimits = {
  maxBytes: 5 * 1024 * 1024,
  maxWireBytes: 5 * 1024 * 1024,
  timeoutMs: 15_000,
  maxRedirects: 3,
};

/**
 * The most a response may decode to when the request asks for more than the default: the one
 * answer in which a hiring system lists every posting of a large employer with its text. What
 * arrives on the wire keeps its own, smaller limit.
 */
export const LIST_MAX_BYTES = 32 * 1024 * 1024;

/**
 * T-825: the most a list may decode to when it is read as a stream (`FetchRequest.stream`), one
 * posting held at a time. The largest employers send 40 MB and more with every description;
 * this stops an endless answer long after them. On the wire the same list may be 16 MiB.
 */
export const STREAMED_LIST_MAX_BYTES = 128 * 1024 * 1024;
export const STREAMED_LIST_WIRE_BYTES = 16 * 1024 * 1024;

/** Takes the decoded body of one request chunk by chunk instead of the fetcher keeping it. */
export interface BodySink {
  write(chunk: Buffer): void;
  /** The body arrived whole; a throw here fails the request. */
  end(): void;
}

export interface FetchRequest {
  readonly url: string;
  /**
   * A larger limit on the decoded body for this request, at most LIST_MAX_BYTES. Only a
   * connector's list read sets it; every other request keeps the fetcher's limit.
   */
  readonly maxBytes?: number | undefined;
  /**
   * Called once, when the decoded body first passes the fetcher's own limit under a larger
   * `maxBytes`. If it throws, the read ends there with that error (core/large-lists.ts).
   */
  readonly onLarge?: (() => void) | undefined;
  /**
   * T-825: a 2xx JSON answer goes to the sink chunk by chunk and `body` stays empty, so the list of
   * the largest employers is never held whole. Raises the limits to STREAMED_LIST_*. Any other
   * answer (an error, a page that is not JSON) is read as usual.
   */
  readonly stream?: BodySink | undefined;
  readonly etag?: string;
  readonly lastModified?: string;
  readonly accept?: string;
  /**
   * T-823: when the caller's own deadline runs out, on the limiter's clock. A host whose budget
   * only opens after it is not waited for (the limiters throw `HostBudgetExhausted`).
   */
  readonly deadlineAtMs?: number | undefined;
}

export interface FetchResult {
  readonly status: number;
  /** Final URL after redirects. */
  readonly url: string;
  readonly notModified: boolean;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
  readonly etag?: string;
  readonly lastModified?: string;
  /** URLs of the redirect hops followed, in order. */
  readonly redirects: readonly string[];
}

export type Fetcher = (req: FetchRequest, signal?: AbortSignal) => Promise<FetchResult>;

export interface SafeFetcherOptions {
  readonly transport: Transport;
  /** e.g. `AutopilotBot/1.0 (+https://example.com/bot)`; must name a contact page. */
  readonly userAgent: string;
  readonly resolve?: Resolver;
  readonly limits?: Partial<FetchLimits>;
  /**
   * Narrows the hosts this fetcher may reach, on top of the public-address rules. Checked on the
   * requested URL and on every redirect hop, before any DNS lookup; a refusal is
   * `FetchPolicyError('host_not_allowed')`. Used by agents that may only touch one company's site.
   */
  readonly allowHost?: (host: string) => boolean;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = /^[A-Za-z][A-Za-z0-9-]*\/[0-9][0-9A-Za-z.-]* \(\+https:\/\/[^\s)]+\)$/;

/** Resolver backed by the system resolver, returning every answer. */
export const systemResolver: Resolver = async (hostname) =>
  (await lookup(hostname, { all: true, order: 'verbatim' })).map((a) => ({
    address: a.address,
    family: a.family === 6 ? 6 : 4,
  }));

function decoderFor(encoding: string | undefined): Transform | undefined {
  const e = (encoding ?? 'identity').trim().toLowerCase();
  if (e === '' || e === 'identity') return undefined;
  if (e === 'gzip' || e === 'x-gzip') return createGunzip();
  if (e === 'deflate') return createInflate();
  if (e === 'br') return createBrotliDecompress();
  throw new FetchPolicyError('unsupported_encoding', `content-encoding ${e} is not supported`);
}

function wireCounter(max: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      seen += chunk.length;
      if (seen > max) {
        done(
          new FetchPolicyError('response_too_large', `response exceeds ${String(max)} wire bytes`),
        );
      } else done(null, chunk);
    },
  });
}

async function readCapped(
  body: Readable,
  encoding: string | undefined,
  limits: FetchLimits,
  signal: AbortSignal,
  large?: { readonly over: number; readonly on: () => void },
  stream?: BodySink,
): Promise<Buffer> {
  const decoder = decoderFor(encoding);
  const chunks: Buffer[] = [];
  let size = 0;
  // pipeline() may surface the teardown AbortError instead of the sink's error; keep ours.
  let refused: Error | undefined;
  const sink = async (source: AsyncIterable<Buffer>): Promise<void> => {
    for await (const chunk of source) {
      const before = size;
      size += chunk.length;
      if (large !== undefined && before <= large.over && size > large.over) {
        try {
          large.on();
        } catch (err) {
          refused = err instanceof Error ? err : new Error('large read refused');
          throw refused;
        }
      }
      if (size > limits.maxBytes) {
        refused = new FetchPolicyError(
          'response_too_large',
          `response exceeds ${String(limits.maxBytes)} bytes`,
        );
        throw refused;
      }
      if (stream === undefined) chunks.push(chunk);
      else stream.write(chunk);
    }
  };
  try {
    if (decoder) await pipeline(body, wireCounter(limits.maxWireBytes), decoder, sink, { signal });
    else await pipeline(body, wireCounter(limits.maxWireBytes), sink, { signal });
  } catch (err) {
    throw refused ?? err;
  }
  stream?.end();
  return Buffer.concat(chunks, size);
}

type Hop =
  | { readonly kind: 'redirect'; readonly to: URL }
  | {
      readonly kind: 'done';
      readonly status: number;
      readonly headers: Record<string, string>;
      readonly body: Buffer;
    };

interface HopContext {
  readonly options: SafeFetcherOptions;
  readonly limits: FetchLimits;
  readonly resolve: Resolver;
  readonly signal: AbortSignal;
  readonly large?: { readonly over: number; readonly on: () => void } | undefined;
  /** The wire and decoded limits of a request that may be streamed. */
  readonly streamed: FetchLimits;
}

const isJsonAnswer = (status: number, headers: Record<string, string>): boolean =>
  status >= 200 && status < 300 && (headers['content-type'] ?? '').toLowerCase().includes('json');

/** One request to a checked URL; redirects are reported, not followed. */
async function fetchHop(
  ctx: HopContext,
  url: URL,
  req: FetchRequest,
  first: boolean,
): Promise<Hop> {
  const address: ResolvedAddress = await resolvePublic(url.hostname, ctx.resolve);
  const headers: Record<string, string> = {
    'user-agent': ctx.options.userAgent,
    accept: req.accept ?? 'application/json, text/html;q=0.9, */*;q=0.1',
    'accept-encoding': 'gzip, br, deflate',
  };
  // Conditional headers apply to the URL the caller asked for only.
  if (first && req.etag !== undefined) headers['if-none-match'] = req.etag;
  if (first && req.lastModified !== undefined) headers['if-modified-since'] = req.lastModified;
  const res = await ctx.options.transport({ url, address, headers, signal: ctx.signal });

  if (REDIRECTS.has(res.status)) {
    res.body.destroy();
    const location = res.headers['location'];
    if (location === undefined) {
      throw new FetchPolicyError('redirect_without_location', 'redirect without Location');
    }
    return { kind: 'redirect', to: new URL(location, url) };
  }
  const stream = req.stream !== undefined && isJsonAnswer(res.status, res.headers);
  const limits = stream ? ctx.streamed : ctx.limits;
  const declared = Number(res.headers['content-length']);
  if (Number.isFinite(declared) && declared > limits.maxWireBytes) {
    res.body.destroy();
    throw new FetchPolicyError(
      'response_too_large',
      `content-length ${String(declared)} exceeds the cap`,
    );
  }
  if (res.status === 304) {
    res.body.destroy();
    return { kind: 'done', status: 304, headers: res.headers, body: Buffer.alloc(0) };
  }
  const body = await readCapped(
    res.body,
    res.headers['content-encoding'],
    limits,
    ctx.signal,
    ctx.large,
    stream ? req.stream : undefined,
  );
  return { kind: 'done', status: res.status, headers: res.headers, body };
}

/** The decoded limit of one request, and the hook for a read that passes the ordinary one. */
function sizesFor(
  limits: FetchLimits,
  req: FetchRequest,
): Pick<HopContext, 'limits' | 'large' | 'streamed'> {
  const maxBytes =
    req.maxBytes === undefined
      ? limits.maxBytes
      : Math.max(limits.maxBytes, Math.min(req.maxBytes, LIST_MAX_BYTES));
  return {
    limits: { ...limits, maxBytes },
    streamed: {
      ...limits,
      maxBytes: Math.max(limits.maxBytes, limits.streamedMaxBytes ?? STREAMED_LIST_MAX_BYTES),
      maxWireBytes: Math.max(limits.maxWireBytes, STREAMED_LIST_WIRE_BYTES),
    },
    large: req.onLarge === undefined ? undefined : { over: limits.maxBytes, on: req.onLarge },
  };
}

export function createSafeFetcher(options: SafeFetcherOptions): Fetcher {
  if (!USER_AGENT.test(options.userAgent)) {
    throw new Error('userAgent must look like "Name/1.0 (+https://contact-page)"');
  }
  const limits: FetchLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const resolve = options.resolve ?? systemResolver;

  return async (req, outer) => {
    const deadline = AbortSignal.timeout(limits.timeoutMs);
    const signal = outer ? AbortSignal.any([outer, deadline]) : deadline;
    const ctx: HopContext = { options, resolve, signal, ...sizesFor(limits, req) };
    const redirects: string[] = [];
    const checked = (input: string | URL): URL => {
      const u = assertFetchableUrl(input);
      const host = u.hostname.toLowerCase().replace(/\.$/, '');
      if (options.allowHost && !options.allowHost(host)) {
        throw new FetchPolicyError('host_not_allowed', `host ${host} is not allowed here`);
      }
      return u;
    };
    let url = checked(req.url);
    try {
      for (;;) {
        const hop = await fetchHop(ctx, url, req, redirects.length === 0);
        if (hop.kind === 'redirect') {
          if (redirects.length >= limits.maxRedirects) {
            throw new FetchPolicyError(
              'too_many_redirects',
              `more than ${String(limits.maxRedirects)} redirects`,
            );
          }
          url = checked(hop.to);
          redirects.push(url.href);
          continue;
        }
        const etag = hop.headers['etag'];
        const lastModified = hop.headers['last-modified'];
        return {
          status: hop.status,
          url: url.href,
          notModified: hop.status === 304,
          headers: hop.headers,
          body: hop.body,
          ...(etag === undefined ? {} : { etag }),
          ...(lastModified === undefined ? {} : { lastModified }),
          redirects,
        };
      }
    } catch (err) {
      if (deadline.aborted && !(err instanceof FetchPolicyError)) {
        throw new FetchPolicyError('timeout', `fetch exceeded ${String(limits.timeoutMs)} ms`);
      }
      throw err;
    }
  };
}
