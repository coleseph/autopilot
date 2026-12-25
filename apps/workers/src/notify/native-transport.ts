/**
 * The real transports for APNs and FCM (T-934 D5, D8). Both take their host from a constant; the
 * only way to change it is the `origin` option, which exists so a test can point at a local server
 * and which the composition root never passes. Nothing here logs a path, a token or a body.
 */
import { connect, type ClientHttp2Session } from 'node:http2';
import type { ApnsRequest, ApnsResponse, ApnsTransport } from './apns.js';
import type { FcmRequest, FcmResponse, FcmTransport } from './fcm.js';

/**
 * One HTTP/2 session per host and per process, reopened when it closes. `close()` is for
 * `gracefulStop`: it lets in-flight requests finish.
 */
export function http2ApnsTransport(options: { readonly origin?: (host: string) => string } = {}): {
  readonly transport: ApnsTransport;
  readonly close: () => void;
} {
  const sessions = new Map<string, ClientHttp2Session>();
  const sessionFor = (host: string): ClientHttp2Session => {
    const existing = sessions.get(host);
    if (existing !== undefined && !existing.closed && !existing.destroyed) return existing;
    const session = connect(options.origin?.(host) ?? `https://${host}`);
    // An idle session that the server closed is replaced on the next send; an error here only
    // marks it dead, and the request in flight reports its own failure.
    session.on('error', () => {
      sessions.delete(host);
    });
    session.on('close', () => {
      if (sessions.get(host) === session) sessions.delete(host);
    });
    sessions.set(host, session);
    return session;
  };
  const transport: ApnsTransport = (req: ApnsRequest) =>
    new Promise<ApnsResponse>((resolve, reject) => {
      const stream = sessionFor(req.host).request({
        ':method': 'POST',
        ':path': req.path,
        ...req.headers,
      });
      let status = 0;
      const chunks: Buffer[] = [];
      stream.setTimeout(req.timeoutMs, () => {
        stream.close();
        reject(new Error('APNs request timed out'));
      });
      stream.on('response', (headers) => {
        status = Number(headers[':status']);
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('error', () => {
        reject(new Error('APNs request failed'));
      });
      stream.on('end', () => {
        let reason: string | undefined;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reason?: unknown };
          if (typeof parsed.reason === 'string') reason = parsed.reason;
        } catch {
          // A 200 has no body.
        }
        resolve({ status, ...(reason === undefined ? {} : { reason }) });
      });
      stream.end(req.body);
    });
  return {
    transport,
    close: () => {
      for (const s of sessions.values()) s.close();
      sessions.clear();
    },
  };
}

/** FCM over `fetch`, with a timeout and no redirects. */
export function fetchFcmTransport(fetchImpl: typeof fetch = fetch): FcmTransport {
  return async (req: FcmRequest): Promise<FcmResponse> => {
    let response: Response;
    try {
      response = await fetchImpl(req.url, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        redirect: 'error',
        signal: AbortSignal.timeout(req.timeoutMs),
      });
    } catch {
      throw new Error('FCM request failed');
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    return { status: response.status, ...(body === undefined ? {} : { body }) };
  };
}
